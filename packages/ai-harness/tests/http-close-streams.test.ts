import { getEventListeners } from 'node:events'
import { describe, expect, it } from 'vitest'
import { memoryPersistence } from '@tanstack/ai-persistence'
import { createHarnessHost, defineHarness } from '../src'
import { createHarnessHandler } from '../src/server'
import { gate, mockAdapter, text } from './helpers'
import type { Reply } from './helpers'

interface Frame {
  type?: string
  code?: string
  delta?: string
}

/**
 * The SSE frames of `response`. `until` reads until a frame matches and
 * gives the frames so far. `rest` reads to the end of the stream and gives
 * the frames after the last `until`. It rejects when the stream errors.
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

const isType = (type: string) => (frame: Frame) => frame.type === type

/** A model call that starts, waits for `until`, and then says `content`. */
const pausedReply =
  (until: Promise<void>, content: string): Reply =>
  () =>
    (async function* () {
      const [started, ...rest] = text(content)
      if (started) yield started
      await until
      yield* rest
    })()

/**
 * One host with two handlers: `closing` has a `signal`, and `other` has
 * none, as a second server of the same host.
 */
function setup(replies: Array<Reply> = []) {
  const { adapter, calls } = mockAdapter(replies)
  const harness = defineHarness({ name: 'test/close-streams', adapter })
  const host = createHarnessHost({ persistence: memoryPersistence() })
  const shutdown = new AbortController()
  const closing = createHarnessHandler({
    host,
    harness,
    openAccess: true,
    signal: shutdown.signal,
  })
  const other = createHarnessHandler({ host, harness, openAccess: true })
  const request = (path: string, body?: object) =>
    new Request(`http://h.test/api/${path}`, {
      ...(body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    })
  const runBody = (runId: string) => ({
    threadId: 't-1',
    runId,
    messages: [{ id: `m-${runId}`, role: 'user', content: 'Hello.' }],
    tools: [],
    context: [],
  })
  return { harness, host, calls, shutdown, closing, other, request, runBody }
}

describe('createHarnessHandler signal', () => {
  it('ends the open event streams of the handler, and not the streams of another handler', async () => {
    const { harness, host, shutdown, closing, other, request } = setup([
      () => text('Hi.'),
    ])
    const events = framesOf(await closing(request('events?threadId=t-1')))
    const hostEvents = framesOf(await closing(request('host-events')))
    const otherEvents = framesOf(await other(request('events?threadId=t-1')))
    await events.until(isType('harness.hello'))
    await hostEvents.until(isType('harness.hello'))
    await otherEvents.until(isType('harness.hello'))

    shutdown.abort()

    // Each stream closes with no error frame.
    expect(await events.rest()).toEqual([])
    expect(await hostEvents.rest()).toEqual([])

    // The session runs a new turn, and the stream of the other handler
    // still gets its events.
    const receipt = await (
      await other(
        request('control', {
          threadId: 't-1',
          input: { op: 'prompt', message: 'Hello.' },
        }),
      )
    ).json()
    expect(receipt.status).toBe('accepted')
    await otherEvents.until(isType('harness.event'))
    const session = await host.open(harness, { threadId: 't-1' })
    expect(await session.settled({ inputId: receipt.inputId })).toMatchObject({
      outcome: 'completed',
    })
    await session.close()

    // `host.close()` still ends the streams that it ends without a signal.
    await host.close()
    await otherEvents.rest()
  })

  it('ends the stream of a running turn, and the turn goes on', async () => {
    const release = gate()
    const { host, shutdown, closing, other, request, runBody } = setup([
      pausedReply(release.opened, 'Done.'),
    ])
    const run = framesOf(await closing(request('run', runBody('run-1'))))
    await run.until(isType('RUN_STARTED'))
    const join = framesOf(
      await closing(request('run?runId=run-1&threadId=t-1')),
    )
    await join.until(isType('RUN_STARTED'))
    const otherJoin = framesOf(
      await other(request('run?runId=run-1&threadId=t-1')),
    )
    await otherJoin.until(isType('RUN_STARTED'))

    shutdown.abort()

    // The streams close before the turn ends: no RUN_FINISHED, no RUN_ERROR.
    expect(await run.rest()).toEqual([])
    expect(await join.rest()).toEqual([])

    // The turn finishes, and the other handler streams it to its end.
    release.open()
    const rest = await otherJoin.until(isType('RUN_FINISHED'))
    const deltas = rest.flatMap((frame) => frame.delta ?? [])
    expect(deltas.join('')).toBe('Done.')
    await otherJoin.cancel()
    await host.close()
  })

  it('answers a new stream request with 503 after the abort, and the other routes as before', async () => {
    const { harness, host, calls, shutdown, closing, request, runBody } = setup(
      [() => text('Hi.')],
    )
    shutdown.abort()

    for (const path of [
      'events?threadId=t-1',
      'host-events',
      'run?runId=run-1&threadId=t-1',
    ]) {
      const response = await closing(request(path))
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'unavailable' })
    }
    const run = await closing(request('run', runBody('run-1')))
    expect(run.status).toBe(503)
    expect(await run.json()).toEqual({ error: 'unavailable' })
    // The refused run started no turn.
    expect(calls).toHaveLength(0)

    // The routes that do not stream still answer.
    expect((await closing(request('capabilities'))).status).toBe(200)
    const hydration = await closing(request('run?threadId=t-1'))
    expect(await hydration.json()).toMatchObject({ messages: [] })
    const control = await closing(
      request('control', {
        threadId: 't-1',
        input: { op: 'prompt', message: 'Hello.' },
      }),
    )
    const receipt = await control.json()
    expect(receipt.status).toBe('accepted')
    const session = await host.open(harness, { threadId: 't-1' })
    expect(await session.settled({ inputId: receipt.inputId })).toMatchObject({
      outcome: 'completed',
    })
    await session.close()
    expect(calls).toHaveLength(1)
    await host.close()
  })

  it('starts no turn when the signal aborts while the handler reads the request', async () => {
    const { host, calls, shutdown, closing, runBody } = setup([
      () => text('Hi.'),
    ])
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          shutdown.abort()
          controller.enqueue(
            new TextEncoder().encode(JSON.stringify(runBody('run-1'))),
          )
          controller.close()
        },
      },
      { highWaterMark: 0 },
    )
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      duplex: 'half',
    }

    const run = await closing(new Request('http://h.test/api/run', init))

    expect(run.status).toBe(503)
    expect(await run.json()).toEqual({ error: 'unavailable' })
    await host.close()
    expect(calls).toHaveLength(0)
  })

  it('removes its abort listener when a stream ends before the abort', async () => {
    const { host, shutdown, closing, request } = setup()
    const events = framesOf(await closing(request('events?threadId=t-1')))
    await events.until(isType('harness.hello'))
    expect(getEventListeners(shutdown.signal, 'abort')).toHaveLength(1)

    await events.cancel()

    expect(getEventListeners(shutdown.signal, 'abort')).toHaveLength(0)
    await host.close()
  })
})
