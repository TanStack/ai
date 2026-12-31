import { describe, expect, it, vi } from 'vitest'
import { EventType } from '@tanstack/ai/client'
import { GenerationClient, VideoGenerationClient } from '../src'
import type { PersistedArtifactRef, StreamChunk } from '@tanstack/ai/client'
import type {
  ConnectConnectionAdapter,
  GenerationHydrationResult,
} from '../src/connection-adapters'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0))

const restoredVideoArtifact: PersistedArtifactRef = {
  role: 'output',
  artifactId: 'artifact-video-1',
  threadId: 'thread-video',
  runId: 'run-video',
  name: 'clip.mp4',
  mimeType: 'video/mp4',
  size: 4096,
  createdAt: '2026-07-06T00:00:00.000Z',
  url: '/api/artifacts/artifact-video-1',
  source: {
    activity: 'video',
    path: 'runs/run-video/clip.mp4',
    provider: 'test',
    model: 'test-video',
    mediaType: 'video',
  },
}

interface HydratableClient {
  mountDevtools(): void
  dispose(): void
  getStatus(): string
  getIsLoading(): boolean
  getError(): Error | undefined
  getResult(): unknown
  getResumeSnapshot(): unknown
}

interface ClientKind {
  name: string
  create: (options: {
    threadId: string
    connection: ConnectConnectionAdapter
    onResult?: (result: unknown) => void
    onError?: (error: Error) => void
    onStatusChange?: (status: string) => void
  }) => HydratableClient
  completeHydration: (id: string) => GenerationHydrationResult
  runningHydration: (
    threadId: string,
    runId: string,
  ) => GenerationHydrationResult
}

const clientKinds: Array<ClientKind> = [
  {
    name: 'GenerationClient',
    create: ({ threadId, connection, onResult, onError, onStatusChange }) =>
      new GenerationClient<{ prompt: string }, { id: string }>({
        threadId,
        connection,
        persistence: true,
        reconstructResult: (restored) =>
          restored.id ? { id: restored.id } : null,
        ...(onResult ? { onResult } : {}),
        ...(onError ? { onError } : {}),
        ...(onStatusChange ? { onStatusChange } : {}),
      }),
    completeHydration: (id) => ({
      resumeSnapshot: {
        schemaVersion: 1,
        resumeState: null,
        status: 'complete',
        result: { id, model: 'test-model' },
      },
      activeRun: null,
    }),
    runningHydration: (threadId, runId) => ({
      resumeSnapshot: {
        schemaVersion: 1,
        resumeState: { threadId, runId },
        status: 'running',
      },
      activeRun: { runId },
    }),
  },
  {
    name: 'VideoGenerationClient',
    create: ({ threadId, connection, onResult, onError, onStatusChange }) =>
      new VideoGenerationClient({
        threadId,
        connection,
        persistence: true,
        ...(onResult ? { onResult } : {}),
        ...(onError ? { onError } : {}),
        ...(onStatusChange ? { onStatusChange } : {}),
      }),
    completeHydration: (id) => ({
      resumeSnapshot: {
        schemaVersion: 1,
        resumeState: null,
        status: 'complete',
        activity: 'video',
        result: {
          id,
          model: 'test-video',
          providerJobId: id,
          artifacts: [restoredVideoArtifact],
        },
      },
      activeRun: null,
    }),
    runningHydration: (threadId, runId) => ({
      resumeSnapshot: {
        schemaVersion: 1,
        resumeState: { threadId, runId },
        status: 'running',
        activity: 'video',
      },
      activeRun: { runId },
    }),
  },
]

describe.each(clientKinds)(
  '$name dispose during mount hydration',
  ({ create, completeHydration, runningHydration }) => {
    it('does not call joinRun when a running hydration settles after dispose', async () => {
      const hydration = createDeferred<GenerationHydrationResult>()
      const joinRun = vi.fn(async function* (): AsyncGenerator<StreamChunk> {
        await new Promise(() => {})
      })
      const onStatusChange = vi.fn()

      const client = create({
        threadId: 'thread-dispose-running',
        connection: {
          async *connect() {},
          hydrateGeneration: () => hydration.promise,
          joinRun,
        },
        onStatusChange,
      })

      client.mountDevtools()
      client.dispose()

      hydration.resolve(
        runningHydration('thread-dispose-running', 'run-live-1'),
      )
      await flushMicrotasks()

      expect(joinRun).not.toHaveBeenCalled()
      expect(client.getStatus()).toBe('idle')
      expect(client.getIsLoading()).toBe(false)
      expect(client.getResumeSnapshot()).toBeUndefined()
      expect(onStatusChange).not.toHaveBeenCalled()
    })

    it('does not fire onResult or mutate state when a complete hydration settles after dispose', async () => {
      const hydration = createDeferred<GenerationHydrationResult>()
      const onResult = vi.fn()
      const onStatusChange = vi.fn()

      const client = create({
        threadId: 'thread-dispose-complete',
        connection: {
          async *connect() {},
          hydrateGeneration: () => hydration.promise,
        },
        onResult,
        onStatusChange,
      })

      client.mountDevtools()
      client.dispose()

      hydration.resolve(completeHydration('result-late'))
      await flushMicrotasks()

      expect(onResult).not.toHaveBeenCalled()
      expect(onStatusChange).not.toHaveBeenCalled()
      expect(client.getResult()).toBeNull()
      expect(client.getStatus()).toBe('idle')
      expect(client.getResumeSnapshot()).toBeUndefined()
    })

    it('does not fire onError when a hydration rejection settles after dispose', async () => {
      const hydration = createDeferred<GenerationHydrationResult>()
      const onError = vi.fn()
      const onStatusChange = vi.fn()

      const client = create({
        threadId: 'thread-dispose-error',
        connection: {
          async *connect() {},
          hydrateGeneration: () => hydration.promise,
        },
        onError,
        onStatusChange,
      })

      client.mountDevtools()
      client.dispose()

      hydration.reject(new Error('network down'))
      await flushMicrotasks()

      expect(onError).not.toHaveBeenCalled()
      expect(onStatusChange).not.toHaveBeenCalled()
      expect(client.getError()).toBeUndefined()
      expect(client.getStatus()).toBe('idle')
    })

    it('does not fire onError when a malformed hydration snapshot settles after dispose', async () => {
      const hydration = createDeferred<GenerationHydrationResult>()
      const onError = vi.fn()

      const client = create({
        threadId: 'thread-dispose-malformed',
        connection: {
          async *connect() {},
          hydrateGeneration: () => hydration.promise,
        },
        onError,
      })

      client.mountDevtools()
      client.dispose()

      hydration.resolve({
        resumeSnapshot: {
          resumeState: null,
          status: 'bogus',
        } as unknown as GenerationHydrationResult['resumeSnapshot'],
        activeRun: null,
      })
      await flushMicrotasks()

      expect(onError).not.toHaveBeenCalled()
      expect(client.getError()).toBeUndefined()
      expect(client.getStatus()).toBe('idle')
    })

    it('ignores stale first hydration after StrictMode mount -> dispose -> remount', async () => {
      const firstHydration = createDeferred<GenerationHydrationResult>()
      const secondHydration = createDeferred<GenerationHydrationResult>()
      let call = 0
      const joinRun = vi.fn(async function* (): AsyncGenerator<StreamChunk> {
        yield {
          type: EventType.RUN_FINISHED,
          runId: 'run-stale',
          threadId: 'thread-strictmode',
          timestamp: Date.now(),
        } satisfies StreamChunk
      })
      const onResult = vi.fn()
      const onError = vi.fn()

      const client = create({
        threadId: 'thread-strictmode',
        connection: {
          async *connect() {},
          hydrateGeneration: () => {
            call += 1
            return call === 1 ? firstHydration.promise : secondHydration.promise
          },
          joinRun,
        },
        onResult,
        onError,
      })

      // Mount 1 -> StrictMode cleanup dispose -> Mount 2 while hydration 1 is in flight.
      client.mountDevtools()
      client.dispose()
      client.mountDevtools()

      // Stale hydration 1 resolves first with a running run; it must be ignored.
      firstHydration.resolve(runningHydration('thread-strictmode', 'run-stale'))
      await flushMicrotasks()

      expect(joinRun).not.toHaveBeenCalled()
      expect(client.getStatus()).toBe('idle')
      expect(client.getResumeSnapshot()).toBeUndefined()

      // Fresh hydration 2 resolves and paints the remounted client.
      secondHydration.resolve(completeHydration('result-fresh'))
      await flushMicrotasks()

      expect(onResult).toHaveBeenCalledTimes(1)
      expect(onError).not.toHaveBeenCalled()
      expect(client.getStatus()).toBe('success')
      expect(client.getResumeSnapshot()).toMatchObject({
        status: 'complete',
        result: { id: 'result-fresh' },
      })
    })

    it('ignores a stale first hydration rejection after StrictMode remount', async () => {
      const firstHydration = createDeferred<GenerationHydrationResult>()
      const secondHydration = createDeferred<GenerationHydrationResult>()
      let call = 0
      const onError = vi.fn()

      const client = create({
        threadId: 'thread-strictmode-err',
        connection: {
          async *connect() {},
          hydrateGeneration: () => {
            call += 1
            return call === 1 ? firstHydration.promise : secondHydration.promise
          },
        },
        onError,
      })

      client.mountDevtools()
      client.dispose()
      client.mountDevtools()

      firstHydration.reject(new Error('stale abort'))
      await flushMicrotasks()

      expect(onError).not.toHaveBeenCalled()
      expect(client.getStatus()).toBe('idle')

      secondHydration.resolve(completeHydration('result-after-stale-err'))
      await flushMicrotasks()

      expect(client.getStatus()).toBe('success')
      expect(client.getResumeSnapshot()).toMatchObject({
        status: 'complete',
        result: { id: 'result-after-stale-err' },
      })
    })

    it('does not call joinRun if a status callback disposes the client during snapshot repaint', async () => {
      const hydration = createDeferred<GenerationHydrationResult>()
      const joinRun = vi.fn(async function* (): AsyncGenerator<StreamChunk> {
        await new Promise(() => {})
      })
      let didDispose = false
      let client!: HydratableClient
      client = create({
        threadId: 'thread-callback-dispose',
        connection: {
          async *connect() {},
          hydrateGeneration: () => hydration.promise,
          joinRun,
        },
        onStatusChange: (status) => {
          if (status === 'generating' && !didDispose) {
            didDispose = true
            client.dispose()
          }
        },
      })

      client.mountDevtools()
      hydration.resolve(
        runningHydration('thread-callback-dispose', 'run-cb-dispose'),
      )
      await flushMicrotasks()

      expect(joinRun).not.toHaveBeenCalled()
      expect(client.getIsLoading()).toBe(false)
    })
  },
)
