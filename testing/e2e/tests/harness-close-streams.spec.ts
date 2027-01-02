import { test, expect } from './fixtures'

/**
 * A handler with a `signal`, as a server that stops: the abort ends its open
 * event stream, and a new stream request gets 503. The `x-harness-streams`
 * header picks the signal in the route, and `POST .../close-streams` aborts
 * it. A handler without that header is another server of the same host: its
 * stream stays open, and the thread still runs turns.
 */

const BASE = '/api/harness-protocol'
const ANSWER = 'Hello over the harness protocol.'

interface Frame {
  type?: string
  event?: { type?: string; delta?: string }
}

/**
 * The SSE frames of a stream. `until` reads until a frame matches. `rest`
 * reads to the end of the stream and gives the frames after the last
 * `until`. It rejects when the stream errors.
 */
function framesOf(response: Response) {
  if (!response.body) throw new Error('The response has no body.')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const queue: Array<Frame> = []
  let buffer = ''
  const readMore = async () => {
    const { value, done } = await reader.read()
    if (done) return false
    buffer += value
    const blocks = buffer.split('\n\n')
    buffer = blocks.pop() ?? ''
    for (const block of blocks) {
      const data = block.split('\n').find((line) => line.startsWith('data: '))
      if (data) queue.push(JSON.parse(data.slice('data: '.length)))
    }
    return true
  }
  return {
    async until(match: (frame: Frame) => boolean) {
      for (;;) {
        const index = queue.findIndex(match)
        if (index >= 0) return queue.splice(0, index + 1)
        if (!(await readMore())) throw new Error('The stream ended first.')
      }
    },
    async rest() {
      while (await readMore());
      return queue.splice(0)
    },
    cancel: () => reader.cancel(),
  }
}

test.describe('harness handler signal', () => {
  test('ends the open event stream of the handler, refuses new streams with 503, and the thread runs on', async ({
    baseURL,
    testId,
    aimockPort,
  }) => {
    const threadId = `close-streams-${testId}`
    const user = {
      authorization: 'Bearer e2e-token',
      'x-test-id': testId,
      'x-aimock-port': String(aimockPort),
    }
    // The server that stops, and another server of the same host.
    const stopping = { ...user, 'x-harness-streams': testId }
    const call = (
      path: string,
      headers: Record<string, string>,
      body?: object,
    ) =>
      fetch(`${baseURL}${BASE}/${path}`, {
        headers: { ...headers, 'content-type': 'application/json' },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
    const run = (headers: Record<string, string>, runId: string) =>
      call('run', headers, {
        threadId,
        runId,
        messages: [
          {
            id: `u-${runId}`,
            role: 'user',
            content: '[harness-protocol] hello',
          },
        ],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      })
    const answerOf = async (response: Response) =>
      (await response.text())
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => JSON.parse(line.slice('data: '.length)))
        .filter((event) => event.type === 'TEXT_MESSAGE_CONTENT')
        .map((event) => event.delta)
        .join('')

    // 1. A first turn makes the thread.
    expect(await answerOf(await run(stopping, `run-1-${testId}`))).toBe(ANSWER)

    // 2. Both servers stream the events of the thread, from its head.
    const { cursor } = await (
      await call(`snapshot?threadId=${threadId}`, user)
    ).json()
    const eventsPath = `events?threadId=${threadId}&from=${cursor}`
    const events = framesOf(await call(eventsPath, stopping))
    const otherEvents = framesOf(await call(eventsPath, user))
    await events.until((frame) => frame.type === 'harness.hello')
    await otherEvents.until((frame) => frame.type === 'harness.hello')

    // 3. The server stops: its stream closes with no error frame.
    expect((await call('close-streams', stopping, {})).status).toBe(204)
    expect(await events.rest()).toEqual([])

    // 4. It refuses new streams, and still answers the other routes.
    const refused = await call(eventsPath, stopping)
    expect(refused.status).toBe(503)
    expect(await refused.json()).toEqual({ error: 'unavailable' })
    const refusedRun = await run(stopping, `run-2-${testId}`)
    expect(refusedRun.status).toBe(503)
    const snapshot = await call(`snapshot?threadId=${threadId}`, stopping)
    expect(snapshot.status).toBe(200)

    // 5. The other server runs the next turn, and its stream gets it.
    expect(await answerOf(await run(user, `run-3-${testId}`))).toBe(ANSWER)
    const turn = await otherEvents.until(
      (frame) => frame.event?.type === 'RUN_FINISHED',
    )
    expect(
      turn
        .flatMap((frame) =>
          frame.event?.type === 'TEXT_MESSAGE_CONTENT'
            ? [frame.event.delta]
            : [],
        )
        .join(''),
    ).toBe(ANSWER)
    await otherEvents.cancel()
  })
})
