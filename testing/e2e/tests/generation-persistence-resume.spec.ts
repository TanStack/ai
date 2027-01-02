import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'
import {
  GenerationClient,
  VideoGenerationClient,
  fetchServerSentEvents,
} from '@tanstack/ai-client'

/**
 * Durable generation survives a MID-RUN reload (Fix A + Fix B).
 *
 * The plain `persistence: true` restore (`generation-persistence-server.spec.ts`)
 * only proves a FINISHED run comes back. This proves the harder guarantee: a run
 * still producing when the client disconnects keeps running to its terminal and
 * is tailed to completion by a mount-time `joinRun`.
 *
 * The harness run holds its result until the client disconnects, so the result
 * lands strictly AFTER the reload — the run cannot finish as a plain done-restore
 * beforehand, making the mid-run rejoin the path under test. The run can only
 * finish because the durability producer is decoupled from the delivery socket
 * (a disconnect cancels the reader, not the run — Fix B) and `RUN_STARTED` is
 * flushed to the log immediately so the mount `joinRun` finds a cursor to tail
 * (Fix A). Without either, the reload would strand the run on `generating` or
 * settle it to `error`.
 *
 * The rejoin is proven positively, not just by an end-state: the streamed run's
 * result id is `image-1`, while the done-restore snapshot the GET would serve
 * for an already-finished run carries a DISTINCT id (`image-restored`). So a
 * green `result-id = image-1` can ONLY come from tailing the live run — if a
 * reload ever degraded to a done-restore, the assertion would fail loudly.
 *
 * Provider-free: `/api/generation-persistence-resume` streams a fixed AG-UI
 * sequence through a `memoryStream` sink (exempt from the aimock policy).
 */

const DURABLE_IMAGE_URL = '/durable/generation-resume/image-1.png'

test.describe('generation persistence (durable mid-run reload)', () => {
  test('a run interrupted by a reload is tailed to completion via joinRun', async ({
    page,
  }) => {
    await page.goto('/generation-persistence-resume')
    await expect(page.getByTestId('hydration-marker')).toBeAttached()
    await expect(page.getByTestId('status')).toHaveText('idle')

    await page.getByTestId('generate-button').click()
    // The run is in flight and its result is still pending (the harness holds it
    // until this client disconnects).
    await expect(page.getByTestId('status')).toHaveText('generating')
    await expect(page.getByTestId('result-id')).toHaveText('none')

    // Reload MID-RUN: the live response is cancelled while the run is producing.
    // Only the surviving durable producer + a mount `joinRun` can finish it.
    await page.reload()
    await expect(page.getByTestId('hydration-marker')).toBeAttached()

    // The rejoin tails the log to the terminal: success, not a stranded
    // `generating` and not an `error`. `image-1` is the STREAMED run's id — the
    // done-restore snapshot would read `image-restored`, so this proves the
    // client tailed the live run rather than restoring a finished one.
    await expect(page.getByTestId('status')).toHaveText('success', {
      timeout: 15_000,
    })
    await expect(page.getByTestId('result-id')).toHaveText('image-1')
    await expect(page.getByTestId('error')).toHaveText('none')
    await expect(page.getByTestId('generated-image')).toHaveCount(1)
    await expect(page.getByTestId('generated-image')).toHaveAttribute(
      'src',
      DURABLE_IMAGE_URL,
    )

    // Server-driven mode keeps no local store — the rejoin came from the server.
    const localKeys = await page.evaluate(() =>
      Object.keys(window.localStorage),
    )
    expect(localKeys.some((k) => k.includes('generation-resume'))).toBe(false)
  })

  for (const kind of ['GenerationClient', 'VideoGenerationClient'] as const) {
    for (const action of [
      kind === 'GenerationClient' ? 'stop' : 'dispose',
    ] as const) {
      test(`${kind} closes a response delivered after ${action}`, async () => {
        let closed!: () => void
        const disconnected = new Promise<void>((resolve) => {
          closed = resolve
        })
        const server = createServer((_request, response) => {
          response.on('close', closed)
          response.writeHead(200, { 'Content-Type': 'text/event-stream' })
          response.write(': waiting\n\n')
        })
        await new Promise<void>((resolve) =>
          server.listen(0, '127.0.0.1', resolve),
        )
        const address = server.address()
        if (!address || typeof address === 'string')
          throw new Error('Missing port')
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        let arrived!: () => void
        const responseArrived = new Promise<void>((resolve) => {
          arrived = resolve
        })
        const fetcher = async () => {
          const response = await fetch(`http://127.0.0.1:${address.port}/`)
          arrived()
          await gate
          return response
        }
        const client =
          kind === 'GenerationClient'
            ? new GenerationClient({ threadId: 'late-response', fetcher })
            : new VideoGenerationClient({ threadId: 'late-response', fetcher })
        try {
          const pending = client.generate({ prompt: 'test' })
          await responseArrived
          client[action]()
          release()
          await pending
          await disconnected
          expect(client.getError()).toBeUndefined()
        } finally {
          client.dispose()
          server.closeAllConnections()
          await new Promise<void>((resolve) => server.close(() => resolve()))
        }
      })
    }

    test(`${kind} does not open a joinRun request when mount hydration settles after dispose`, async () => {
      let releaseHydration!: () => void
      const hydrationGate = new Promise<void>((resolve) => {
        releaseHydration = resolve
      })
      let hydrationRequested!: () => void
      const hydrationArrived = new Promise<void>((resolve) => {
        hydrationRequested = resolve
      })
      const joinRequests: Array<string> = []

      const server = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (url.searchParams.has('offset')) {
          joinRequests.push(request.url ?? '')
          response.writeHead(200, { 'Content-Type': 'text/event-stream' })
          response.end()
          return
        }
        hydrationRequested()
        void hydrationGate.then(() => {
          const threadId = url.searchParams.get('threadId') ?? 'thread-dispose'
          response.writeHead(200, { 'Content-Type': 'application/json' })
          response.end(
            JSON.stringify({
              resumeSnapshot: {
                schemaVersion: 1,
                resumeState: { threadId, runId: 'run-late-join' },
                status: 'running',
              },
              activeRun: { runId: 'run-late-join' },
            }),
          )
        })
      })

      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      )
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Missing HTTP test server port')
      }
      const baseConnection = fetchServerSentEvents(
        `http://127.0.0.1:${address.port}/api/generation`,
      )
      let hydratePromise:
        | ReturnType<NonNullable<typeof baseConnection.hydrateGeneration>>
        | undefined
      const joinRunCalls: Array<string> = []
      const connection: typeof baseConnection = {
        ...baseConnection,
        hydrateGeneration: (threadId) => {
          const pending = baseConnection.hydrateGeneration!(threadId)
          hydratePromise = pending
          return pending
        },
        joinRun: (runId, signal) => {
          joinRunCalls.push(runId)
          return baseConnection.joinRun!(runId, signal)
        },
      }
      const client =
        kind === 'GenerationClient'
          ? new GenerationClient({
              threadId: 'thread-dispose-e2e',
              connection,
              persistence: true,
            })
          : new VideoGenerationClient({
              threadId: 'thread-dispose-e2e',
              connection,
              persistence: true,
            })

      try {
        client.mountDevtools()
        await hydrationArrived
        expect(hydratePromise).toBeDefined()
        client.dispose()
        releaseHydration()

        const hydrated = await hydratePromise!
        expect(hydrated.resumeSnapshot?.status).toBe('running')
        expect(hydrated.activeRun?.runId).toBe('run-late-join')
        // Yield once after the hydration promise settles so the client's
        // post-await continuation runs before assertions.
        await new Promise<void>((resolve) => setTimeout(resolve, 0))

        expect(joinRunCalls).toEqual([])
        expect(joinRequests).toEqual([])
        expect(client.getStatus()).toBe('idle')
        expect(client.getIsLoading()).toBe(false)
      } finally {
        client.dispose()
        server.closeAllConnections()
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    })
  }
})
