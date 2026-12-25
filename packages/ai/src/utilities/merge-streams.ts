/**
 * Yield the items of several async streams as they arrive. If the reader
 * stops early, every stream that is still open is closed, so its `finally`
 * runs.
 */
export async function* mergeStreams<T>(streams: Array<AsyncIterable<T>>) {
  interface ReaderState {
    iterator: AsyncIterator<T>
    done: boolean
  }
  const readers: Array<ReaderState> = streams.map((stream) => ({
    iterator: stream[Symbol.asyncIterator](),
    done: false,
  }))
  const ready: Array<{ reader: ReaderState; result: IteratorResult<T> }> = []
  let readyHead = 0
  let activeCount = readers.length
  let hasFailure = false
  let failure: unknown
  let wake: (() => void) | null = null

  const signalWake = () => {
    const w = wake
    if (w) {
      wake = null
      w()
    }
  }

  const pull = (reader: ReaderState) => {
    reader.iterator.next().then(
      (result) => {
        ready.push({ reader, result })
        signalWake()
      },
      (error: unknown) => {
        if (!hasFailure) {
          hasFailure = true
          failure = error
        }
        signalWake()
      },
    )
  }

  for (const reader of readers) {
    pull(reader)
  }

  try {
    while (activeCount > 0) {
      if (hasFailure) throw failure
      if (readyHead < ready.length) {
        const item = ready[readyHead++]
        if (readyHead >= ready.length) {
          ready.length = 0
          readyHead = 0
        }
        if (!item) continue
        if (item.result.done) {
          item.reader.done = true
          activeCount--
          continue
        }
        yield item.result.value
        pull(item.reader)
        continue
      }
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    }
    if (hasFailure) throw failure
  } finally {
    // The reader stopped early. Close every stream so its finally runs.
    for (const reader of readers) {
      if (!reader.done) {
        void reader.iterator.return?.().catch(() => {})
      }
    }
  }
}
