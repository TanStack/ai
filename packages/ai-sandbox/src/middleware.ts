/**
 * `withSandbox(definition, options?)` — the middleware that PROVIDES the
 * {@link SandboxCapability} a harness adapter requires.
 *
 * - `setup`: resume-or-create the sandbox (via the definition's ensure
 *   algorithm), provide the handle, using the durability seams from
 *   {@link SandboxMiddlewareOptions} (or, failing that, a bus-provided
 *   SandboxInstanceStoreCapability / LocksCapability, then an in-memory
 *   fallback). If `fileEvents` is not false, starts a
 *   watcher that dispatches to sandbox-scoped hooks and forwards to the runtime
 *   sink.
 * - `onFinish`/`onAbort`/`onError`: stop the watcher, snapshot (`after-run`)
 *   and/or destroy per lifecycle.
 *
 * NOTE: `setup` sends the `sandbox.status` activity (`starting`, then `ready`
 * or `failed`) through `ctx.emitActivity`. It also sends the deprecated
 * `sandbox.starting`, `sandbox.created`, and `sandbox.resumed` events through
 * `ctx.emitCustomEvent`. Core streams both live, so the client sees them
 * during the wait.
 */
import {
  CUSTOM_EVENT,
  EventType,
  defineChatMiddleware,
  isTerminalRunStatus,
  provideDetachableRun,
  provideRunDetached,
  sandboxStatusActivity,
  wasCancelRequested,
} from '@tanstack/ai'
import { InMemoryLockStore, LocksCapability } from '@tanstack/ai/locks'
import {
  getPendingTurn,
  getRunDisconnect,
  getSandboxRuntime,
} from '@tanstack/ai/adapter-internals'
import {
  SandboxCapability,
  provideSandbox,
  provideSandboxPolicy,
} from './capabilities'
import {
  provideSandboxDurability,
  resolveSandboxDurability,
} from './durability'
import { SandboxInstanceStoreCapability } from './instance-store'
import { computeWorkspaceHash } from './key'
import { buildFileHookEvent, resolveFileEvents } from './file-diff'
import { ProjectionCapability, provideWorkspaceProjection } from './projection'
import { resolveAllSecrets, resolveSecret } from './secrets'
import { isStoredReplayChunk } from './align'
import { holdRunDriverClaim, runDriverClaimHeldLocally } from './claim'
import {
  createToolHistoryRecorder,
  stripObservedToolCalls,
} from './tool-history'
import { watchWorkspace } from './watch'
import { DEFAULT_WORKSPACE_ROOT } from './bootstrap'
import { resolveHarnessCwd } from './harness-cwd'
import {
  ensureSandboxWithOutcome,
  hasEnsureOutcome,
  withSandboxKeyLock,
} from './sandbox'
import { deleteSnapshotQuietly } from './snapshot-cleanup'
import {
  restoreSandboxFiles,
  captureSandboxFiles,
  captureSandboxArtifacts,
  resolveSandboxSnapshotPolicy,
} from './snapshots'
import type { SandboxSnapshotPolicy } from './snapshots'
import type {
  SandboxCheckpointStore,
  SandboxCheckpointWriterLease,
} from './checkpoint-store'
import { SandboxCheckpointError } from './checkpoint-store'
import type { InternalLogger } from '@tanstack/ai/adapter-internals'
import type { LockStore } from '@tanstack/ai/locks'
import type {
  AbortInfo,
  ChatMiddlewareContext,
  DefinedChatMiddleware,
  ModelMessage,
  RunStore,
  SandboxFileEvent,
  SandboxFileHookEvent,
} from '@tanstack/ai'
import type {
  SandboxDurabilityOptions,
  SandboxRunDurability,
} from './durability'
import type { SandboxInstanceStore } from './instance-store'
import type { ToolHistoryRecorder } from './tool-history'
import type { SandboxHandle } from './contracts'
import type {
  SandboxDefinition,
  SandboxEnsureContext,
  SandboxHooks,
} from './sandbox'
import type { SandboxWatchHandle } from './watch'

/** Per-request state we need to carry from `setup` to the terminal hooks. */
interface SandboxRunState {
  snapshotLease?: SandboxCheckpointWriterLease
  snapshotRenewal?: ReturnType<typeof setTimeout>
  snapshotRenewTask?: Promise<void>
  snapshotCaptureTask?: Promise<void>
  snapshotRenewalGeneration: number
  snapshotStop?: Promise<void>
  /** A detached or paused run cannot later publish portable state. */
  snapshotClosed?: boolean
  snapshotLost?: Error
  snapshotCleaned?: boolean
  /** The run paused at an interrupt (client tool, approval, or middleware wait). */
  interrupted?: boolean
  snapshotConfig?: NonNullable<SandboxMiddlewareOptions['snapshots']>
  snapshotPolicy?: SandboxSnapshotPolicy
  snapshotRuntime?: {
    persistence: NonNullable<
      SandboxMiddlewareOptions['snapshots']
    >['persistence']
    completion: { waitForRunCompletion: () => Promise<void> }
  }
  /**
   * OPTIONAL because the state is registered BEFORE `definition.ensure()` is
   * awaited, and `ensure` is the slowest thing in the whole run — cloning a repo
   * into a fresh sandbox is minutes wide. That window is where the most common
   * disconnect of all lands (a user starts a run and switches away while the UI
   * still says "starting the sandbox"), so it is the one window the teardown and
   * disconnect hooks most need to be able to act in. Registering only after the
   * handle exists left exactly that window uncovered.
   *
   * Nothing the disconnect path does needs the handle: `detachedSince` and
   * `sandboxKey` come from `ensureCtx`, which is built before `ensure` is called.
   * Only `onFinish`'s snapshot needs it, and that cannot run before `setup` has
   * completed.
   */
  handle?: SandboxHandle
  privateHandle?: boolean
  ensureCtx: SandboxEnsureContext
  watcher?: SandboxWatchHandle
  /** In-flight `enriched.diff()` promises queued by the `fileEvents.diff`
   * watcher callback, awaited before teardown so a pending diff isn't
   * dropped when the run finishes/aborts/errors mid-computation. */
  pendingDiffs: Array<Promise<void>>
  /** Logger captured at setup, so terminal hooks can log watcher teardown. */
  logger?: InternalLogger
  /**
   * Ends the fresh producer's driver claim. Absent on an attach, and absent
   * when this chat is already inside a claim (the takeover's own `drive`).
   */
  releaseDriverClaim?: () => void
  /** A terminal hook ran. A claim that `setup` gets after this is released at once. */
  driverClaimEnded?: boolean
  /**
   * Durability resolved once at setup (absent when the run is not durable), so
   * `onAbort` cannot reach a different verdict than the one `setup` published
   * on the capability bus.
   */
  durability?: SandboxRunDurability
  /**
   * Step events already present in the stored log when attaching. A takeover
   * can land right after the first host saved STEP_STARTED or STEP_FINISHED and
   * before the next adapter chunk, so chat() emits that step event unmarked.
   * Each stored step name is consumed at most once here to avoid duplicates on
   * both the live stream and the event log.
   */
  storedSteps?: { started: Set<string>; finished: Set<string> }
  /**
   * Records the harness's own tool calls into the transcript, so a finished run
   * restores its tool cards from the message store instead of only from the (live,
   * rejoin-only) delivery log. See `./tool-history`.
   */
  toolHistory: ToolHistoryRecorder
}

const runState = new WeakMap<object, SandboxRunState>()

function stopSnapshotLease(
  state: SandboxRunState,
  options: { closePortable?: boolean } = {},
): Promise<void> {
  if (options.closePortable) state.snapshotClosed = true
  if (state.snapshotStop) return state.snapshotStop
  if (state.snapshotCleaned) return Promise.resolve()
  state.snapshotCleaned = true
  state.snapshotRenewalGeneration++
  if (state.snapshotRenewal !== undefined) clearTimeout(state.snapshotRenewal)
  state.snapshotRenewal = undefined
  const renewTask = state.snapshotRenewTask
  const captureTask = state.snapshotCaptureTask
  const lease = state.snapshotLease
  state.snapshotLease = undefined
  state.snapshotStop = (async () => {
    await renewTask?.catch(() => {})
    await captureTask?.catch(() => {})
    await lease?.release()
  })()
  return state.snapshotStop
}

function startSnapshotRenewal(state: SandboxRunState): void {
  const lease = state.snapshotLease
  if (!lease) return
  const schedule = (): void => {
    const generation = state.snapshotRenewalGeneration
    state.snapshotRenewal = setTimeout(() => {
      void (async (): Promise<void> => {
        state.snapshotRenewal = undefined
        if (
          state.snapshotCleaned ||
          generation !== state.snapshotRenewalGeneration
        )
          return
        const renewal = Promise.resolve().then(async (): Promise<void> => {
          await lease.renew()
        })
        state.snapshotRenewTask = renewal
        try {
          await renewal
        } catch (error) {
          state.snapshotLost =
            error instanceof Error ? error : new Error(String(error))
        } finally {
          if (state.snapshotRenewTask === renewal)
            state.snapshotRenewTask = undefined
        }
        if (state.snapshotLost) await stopSnapshotLease(state).catch(() => {})
        else if (
          !state.snapshotCleaned &&
          generation === state.snapshotRenewalGeneration
        )
          schedule()
      })()
    }, lease.renewAfterMs)
  }
  schedule()
}

/**
 * Stop the watcher and drain any in-flight `diff()` promises before teardown,
 * so the final file's diff isn't dropped when a run finishes/aborts/errors
 * mid-computation. The `pendingDiffs` await is the load-bearing line — without
 * it a deferred diff resolves after the run is gone and its chunk is lost.
 */
async function drainWatcher(
  state: SandboxRunState,
  phase: 'finish' | 'pause' | 'abort' | 'error',
): Promise<void> {
  // Guard `stop()`: a rejecting watcher teardown must NOT propagate out of
  // here, or the caller skips the `definition.destroy(...)` that follows —
  // leaking the sandbox on exactly the abort path that must ALWAYS tear down.
  try {
    await state.watcher?.stop()
  } catch (error) {
    state.logger?.warn('sandbox watcher stop failed', { phase, error })
  }
  await Promise.allSettled(state.pendingDiffs)
  if (state.watcher) state.logger?.sandbox('sandbox watcher stopped', { phase })
}

function canPublishPortableSnapshot(
  state: SandboxRunState,
  lease: SandboxCheckpointWriterLease,
): boolean {
  if (state.snapshotLost) throw state.snapshotLost
  return (
    !state.snapshotClosed &&
    !state.snapshotCleaned &&
    state.snapshotLease === lease
  )
}

/**
 * Write one portable checkpoint (`checkpoint-${runId}`) of the sandbox files,
 * the conversation, and the artifacts. Every await re-checks
 * `canPublishPortableSnapshot`, so a lost lease or a closed run publishes
 * nothing.
 *
 * Only `'finish'` waits for `waitForRunCompletion`. On `'error'` and `'abort'`
 * that promise rejects with the run's own failure, or never settles for a
 * detachable abort, so waiting there would skip the checkpoint or hang. The
 * wait is also not needed there: core runs the terminal hooks one by one in
 * middleware order, and `withPersistence` must come before `withSandbox`, so
 * its `onError`/`onAbort` has already finished when this runs.
 */
async function capturePortableCheckpoint(
  definition: SandboxDefinition,
  state: SandboxRunState,
  ctx: ChatMiddlewareContext,
  phase: 'finish' | 'abort' | 'error',
) {
  const handle = state.handle
  const task = Promise.resolve().then(async (): Promise<void> => {
    const config = state.snapshotConfig
    const runtime = state.snapshotRuntime
    const lease = state.snapshotLease
    if (!config || !runtime || !handle || !lease) {
      if (state.snapshotLost) throw state.snapshotLost
      return
    }
    if (!canPublishPortableSnapshot(state, lease)) return

    if (phase === 'finish') {
      await runtime.completion.waitForRunCompletion()
      if (!canPublishPortableSnapshot(state, lease)) return
    }

    const conversation = await runtime.persistence.stores.messages.loadThread(
      ctx.threadId,
    )
    if (!canPublishPortableSnapshot(state, lease)) return

    const secrets =
      definition.workspace?.secrets !== undefined
        ? resolveAllSecrets(definition.workspace.secrets)
        : {}
    const files = await captureSandboxFiles(
      handle,
      {
        blobs: config.persistence.stores.blobs,
        workspaceRoot: definition.workspace?.root ?? DEFAULT_WORKSPACE_ROOT,
      },
      state.snapshotPolicy,
      secrets,
    )
    if (!canPublishPortableSnapshot(state, lease)) return

    const artifacts = await captureSandboxArtifacts(
      {
        blobs: config.persistence.stores.blobs,
        artifacts: config.persistence.stores.artifacts,
      },
      ctx.threadId,
      secrets,
    )
    if (!canPublishPortableSnapshot(state, lease)) return

    const parentCheckpointId = await config.checkpoints.getHead(ctx.threadId)
    if (!canPublishPortableSnapshot(state, lease)) return

    try {
      await config.checkpoints.append({
        checkpoint: {
          id: `checkpoint-${ctx.runId}`,
          threadId: ctx.threadId,
          parentCheckpointId,
          createdAt: Date.now(),
          reason: 'automatic',
          sourceRunId: ctx.runId,
          files: files.files,
          conversation,
          artifacts,
        },
        expectedHeadId: parentCheckpointId,
        writer: lease,
      })
    } catch (error) {
      if (state.snapshotLost) throw state.snapshotLost
      throw error
    }
    if (state.snapshotLost) throw state.snapshotLost
  })
  // `stopSnapshotLease` awaits this task, so the lease is not released while
  // an append is still in flight.
  state.snapshotCaptureTask = task
  try {
    await task
  } finally {
    if (state.snapshotCaptureTask === task)
      state.snapshotCaptureTask = undefined
  }
}

/**
 * Best-effort checkpoint for a run that failed or was aborted. A failed capture
 * is logged and never thrown, so it cannot hide the run's own error. A run that
 * paused at an interrupt is not done, so it gets no checkpoint.
 */
async function checkpointFailedRun(
  definition: SandboxDefinition,
  state: SandboxRunState,
  ctx: ChatMiddlewareContext,
  phase: 'abort' | 'error',
) {
  if (state.interrupted) return
  try {
    await capturePortableCheckpoint(definition, state, ctx, phase)
  } catch (error) {
    state.logger?.warn(`sandbox checkpoint on ${phase} failed`, {
      runId: ctx.runId,
      phase,
      error,
    })
  }
}

/**
 * Record the two facts a later attach and the reaper both need, then publish the
 * detach verdict core reads.
 *
 * Shared by the DISCONNECT subscriber registered in `setup` (the run is still
 * going — the normal case) and `onAbort`'s detach branch (the run is being torn
 * down while detachable), so the two can never write a different shape of detach.
 *
 * GUARDED, and reports failure rather than throwing. `update` is a documented
 * no-op for an unknown runId, so a vanished record does not turn teardown into a
 * throw; a genuinely rejecting store is the caller's to react to — `onAbort` falls
 * through to destroying the sandbox, because a DESTROYED sandbox beats an
 * unreachable one, while the disconnect subscriber has nothing to fall back to
 * (the run is alive and still using the sandbox) and simply leaves the verdict
 * unpublished.
 *
 * The verdict is published ONLY on success. Publishing it after a failed record
 * write would leave core holding the log open for a takeover that can never be
 * found, since nothing in the store points at the run.
 */
async function recordDetach(
  definition: SandboxDefinition,
  state: SandboxRunState,
  durability: SandboxRunDurability,
  ctx: ChatMiddlewareContext,
  phase: 'disconnect' | 'abort',
): Promise<boolean> {
  try {
    // A late abort from a superseded host can run after takeover has already
    // completed the run. Re-stamping `detachedSince` then leaves a finished
    // record looking detached. Skip the write; return true so `onAbort` does
    // not treat this as a failed stamp and destroy the sandbox.
    try {
      const current = await durability.runs.get(ctx.runId)
      if (current !== null && isTerminalRunStatus(current.status)) {
        return true
      }
    } catch {
      // Unreadable store: still try the update. A get() failure must not skip
      // the stamp — that is how a cancel-probe rejection used to skip both
      // detach and destroy.
    }
    // The record already exists: `setup` pre-creates it for every durable run
    // BEFORE `ensure`, precisely so this stamp cannot land on a runId the store has
    // never heard of — `RunStore.update` is a documented no-op for an unknown
    // runId, which is how the detach used to be lost silently (measured against the
    // browser repro: `detached_since` and `sandbox_key` both stayed NULL for a run
    // that had genuinely detached). If it has since vanished, that no-op is the
    // correct outcome and this must not throw.
    await durability.runs.update(ctx.runId, {
      detachedSince: Date.now(),
      sandboxKey: definition.key(state.ensureCtx),
    })
  } catch (error) {
    state.logger?.warn('sandbox detach record write failed', {
      runId: ctx.runId,
      phase,
      error,
    })
    return false
  }
  // Core's durable delivery sink reads this (see `RunDetachedCapability`) and
  // leaves the run's log OPEN instead of appending a synthetic terminal
  // `RUN_ERROR` and closing it — a terminalized log ends a later attach's replay
  // at the prefix and diverges the takeover's journal replay, which recorded a
  // healthy detached run as `'failed'`.
  provideRunDetached(ctx, true)
  return true
}

/**
 * Whether an out-of-band cancel has been recorded for this run, in EITHER band.
 * A user pressing Stop and a user closing the tab produce the IDENTICAL
 * connection close, so intent is never inferred from the disconnect itself: it
 * arrives in-process (the abort reason carried the cancel sentinel) or durably
 * (another host recorded it on the run record).
 */
async function cancelIntent(
  durability: SandboxRunDurability | undefined,
  runId: string,
  inProcess: boolean,
): Promise<boolean> {
  if (inProcess) return true
  if (durability === undefined) return false
  // No guard needed here, and one would be dead code: `wasCancelRequested` already
  // answers `false` for a store read that rejects. That matters on this path,
  // because a rejection escaping into `onAbort` would skip BOTH of its branches at
  // once, leaving a sandbox that is neither reclaimable nor destroyed. The test
  // 'DETACHES when the cancel probe REJECTS' pins the composition.
  return wasCancelRequested(durability.runs, runId)
}

/** Defensively pull tenant scoping out of the runtime context, if present. */
function tenantFrom(
  context: unknown,
): { userId?: string; orgId?: string } | undefined {
  if (context === null || typeof context !== 'object') return undefined
  const c = context as Record<string, unknown>
  const userId = typeof c.userId === 'string' ? c.userId : undefined
  const orgId = typeof c.orgId === 'string' ? c.orgId : undefined
  if (userId === undefined && orgId === undefined) return undefined
  return { userId, orgId }
}

/**
 * Durability seams for a sandboxed run. Both are optional; each independently
 * falls back to a process-lifetime in-memory default, which is correct for a
 * single process but NOT across replicas.
 */
export interface SandboxMiddlewareOptions<TOffset extends string = string> {
  snapshots?: {
    persistence: {
      stores: {
        messages: {
          loadThread: (threadId: string) => Promise<ReadonlyArray<ModelMessage>>
        }
        artifacts: {
          listForThread: (threadId: string) => Promise<
            ReadonlyArray<{
              artifactId: string
              runId: string
              threadId: string
              blobKey: string
              name: string
              mimeType: string
              size: number
              createdAt: number
            }>
          >
        }
        blobs: {
          get: (key: string) => Promise<{
            arrayBuffer: () => Promise<ArrayBuffer>
          } | null>
          head: (key: string) => Promise<unknown>
          put: (key: string, body: Uint8Array) => Promise<unknown>
        }
      }
    }
    checkpoints: SandboxCheckpointStore
    policy?: SandboxSnapshotPolicy
  }
  /**
   * Durable instance map (which provider sandbox to resume for a key). Pass
   * your own store to make resume survive across processes/replicas.
   *
   * Takes precedence over a store provided on the capability bus (see
   * `provideSandboxInstanceStore`), so the call site wins over ambient wiring.
   */
  instances?: SandboxInstanceStore
  /**
   * Distributed lock serializing resume-or-create for one key. Needed for
   * multi-replica correctness so two concurrent runs don't both create.
   *
   * Prefer `withLocks` from `@tanstack/ai/locks` when other middleware also
   * needs the lock; use this option to scope one to this sandbox. Takes
   * precedence over a bus-provided lock.
   */
  locks?: LockStore
  /**
   * Run lifecycle records. Pair with `durability.adapter` to make a run
   * DETACHABLE: a client disconnect then leaves the agent running and records
   * `detachedSince` instead of destroying the sandbox.
   *
   * Pass the SAME store chat persistence uses (`persistence.stores.runs`) so
   * one record describes the run instead of two that can disagree.
   *
   * Defaults to `undefined`: an app that passes neither this nor `durability`
   * keeps today's destroy-on-disconnect behavior exactly.
   */
  runs?: RunStore
  /**
   * Delivery durability for the run's event log, plus the journal and detach
   * knobs. Requires `runs`; either alone is not durable.
   *
   * `TOffset` is inferred from the adapter passed here, so a branded-cursor
   * backend (`durableStream`) wires without a cast and without the call site
   * ever naming the parameter.
   */
  durability?: SandboxDurabilityOptions<TOffset>
}

/**
 * Resolve the ensure seams. Precedence is explicit option → capability bus →
 * (in `ensure`) the in-memory fallback. The option wins because it is visible
 * at the call site; the bus remains for platform/framework injection.
 */
function buildEnsureCtx(
  ctx: ChatMiddlewareContext,
  // Narrowed to the two seams it reads rather than taking the whole options
  // object: `SandboxMiddlewareOptions` is now generic in the durability offset,
  // and `SandboxMiddlewareOptions<TOffset>` is not assignable to
  // `SandboxMiddlewareOptions<string>`. Both members here are offset-free, so
  // the narrowing keeps this helper independent of that parameter entirely.
  options: Pick<SandboxMiddlewareOptions, 'instances' | 'locks'> | undefined,
): SandboxEnsureContext {
  return {
    threadId: ctx.threadId,
    runId: ctx.runId,
    store:
      options?.instances ?? ctx.getOptional(SandboxInstanceStoreCapability),
    locks: options?.locks ?? ctx.getOptional(LocksCapability),
    tenant: tenantFrom(ctx.context),
    signal: ctx.signal,
    adapterName: ctx.provider,
    logger: getSandboxRuntime(ctx, { optional: true })?.logger,
  }
}

function releaseDriverClaim(state: SandboxRunState | undefined): void {
  if (state === undefined) return
  state.driverClaimEnded = true
  const release = state.releaseDriverClaim
  state.releaseDriverClaim = undefined
  release?.()
}

/**
 * Dispatch a sandbox file event to the per-type hooks declared on the
 * definition. Errors in individual hooks are swallowed so one bad hook
 * cannot break the run — but are logged under the `errors` category first, so
 * a throwing hook is observable (matching the run-scoped path in the engine
 * and the behavior the observability docs promise).
 */
async function dispatchDefinitionHooks(
  hooks: SandboxHooks | undefined,
  event: SandboxFileHookEvent,
  logger?: InternalLogger,
): Promise<void> {
  if (!hooks) return
  const typed = (
    {
      create: 'onFileCreate',
      change: 'onFileChange',
      delete: 'onFileDelete',
    } as const
  )[event.type]
  for (const fn of [hooks.onFile, hooks[typed]]) {
    if (!fn) continue
    try {
      await fn(event)
    } catch (error) {
      // swallowed — one bad hook must not break the run — but logged so the
      // failure isn't invisible.
      logger?.errors('sandbox file hook failed', {
        path: event.path,
        type: event.type,
        error,
      })
    }
  }
}

export function withSandbox<TOffset extends string = string>(
  definition: SandboxDefinition,
  options?: SandboxMiddlewareOptions<TOffset>,
): DefinedChatMiddleware<
  unknown,
  readonly [],
  | readonly [typeof SandboxCapability, typeof ProjectionCapability]
  | readonly [typeof SandboxCapability]
> {
  return defineChatMiddleware({
    name: 'sandbox',
    // Listed only when setup will call provide(). chat() checks `requires`
    // against this array before setup. Policy, durability, and detach stay
    // off the list: they depend on other options and are read optionally.
    provides:
      definition.workspace !== undefined
        ? [SandboxCapability, ProjectionCapability]
        : [SandboxCapability],
    optionalRequires: [SandboxInstanceStoreCapability, LocksCapability],

    async setup(ctx) {
      const ensureCtx = buildEnsureCtx(ctx, options)
      const snapshotConfig = options?.snapshots
      const snapshotWorkspaceHash = definition.workspace
        ? computeWorkspaceHash(definition.workspace)
        : undefined
      const snapshotPolicy = snapshotConfig
        ? resolveSandboxSnapshotPolicy(
            snapshotConfig.policy,
            snapshotWorkspaceHash,
          )
        : undefined
      let snapshotRuntime:
        | {
            persistence: {
              stores: {
                messages: {
                  loadThread: (
                    id: string,
                  ) => Promise<ReadonlyArray<ModelMessage>>
                }
                artifacts: {
                  listForThread: (id: string) => Promise<
                    ReadonlyArray<{
                      artifactId: string
                      runId: string
                      threadId: string
                      blobKey: string
                      name: string
                      mimeType: string
                      size: number
                      createdAt: number
                    }>
                  >
                }
                blobs: {
                  get: (key: string) => Promise<{
                    arrayBuffer: () => Promise<ArrayBuffer>
                  } | null>
                  head: (key: string) => Promise<unknown>
                  put: (key: string, body: Uint8Array) => Promise<unknown>
                }
              }
            }
            completion: { waitForRunCompletion: () => Promise<void> }
          }
        | undefined
      let snapshotLease: SandboxCheckpointWriterLease | undefined
      if (snapshotConfig) {
        if (
          !snapshotConfig.persistence?.stores?.messages ||
          !snapshotConfig.persistence.stores.artifacts ||
          !snapshotConfig.persistence.stores.blobs
        )
          throw new Error(
            'Sandbox snapshots require persistence stores.messages, stores.artifacts, and stores.blobs',
          )
        const persistenceModule = await import('@tanstack/ai-persistence')
        const persistence = ctx.getOptional(
          persistenceModule.PersistenceCapability,
        )
        if (persistence === undefined)
          throw new Error(
            'Sandbox snapshots require withPersistence(snapshots.persistence) before withSandbox',
          )
        if (persistence !== snapshotConfig.persistence)
          throw new Error(
            'Sandbox snapshots require the same persistence instance passed to withPersistence',
          )
        const completion = ctx.getOptional(
          persistenceModule.PersistenceCompletionCapability,
        )
        if (!completion)
          throw new Error(
            'Sandbox snapshots require withPersistence before withSandbox',
          )
        snapshotRuntime = {
          persistence: snapshotConfig.persistence,
          completion,
        }
        snapshotLease = await snapshotConfig.checkpoints.acquireWriter(
          ctx.threadId,
        )
      }

      // Resolving here (not lazily on the abort path) is what keeps `setup` and
      // `onAbort` on one verdict: the payload the bus carries is the same object
      // the teardown path consults.
      // `TOffset` is passed explicitly: `options` is possibly `undefined` here,
      // so inference has nothing to work from on that branch and would fall
      // back to the `= string` default, re-erecting the very wall this
      // parameter exists to remove.
      const durability = resolveSandboxDurability<TOffset>(options)
      if (durability !== undefined) {
        provideSandboxDurability(ctx, durability)
        // A neutral boolean core owns, so `@tanstack/ai-persistence` can ask
        // "is this run detachable?" without depending on this package.
        provideDetachableRun(ctx, true)
      }

      // Pull the runtime (and its logger) up front so `baseSha` capture and
      // hook dispatch below can log through the same `sandbox`/`errors`
      // categories the engine uses.
      const runtime = getSandboxRuntime(ctx, { optional: true })
      const logger = runtime?.logger

      // REGISTER THE RUN STATE NOW — before `definition.ensure()`, not merely
      // before the end of `setup`.
      //
      // `onAbort` and the disconnect subscriber both need this state, so until
      // this map is populated they are silent no-ops. `ensure` is the LONGEST
      // await in the entire run (create a sandbox, clone a repo — minutes), and it
      // is where the most common disconnect of all lands: a user starts a run and
      // switches away while the UI still says "starting the sandbox". Registering
      // after `ensure` returned still left that whole window uncovered.
      //
      // Leaving it uncovered loses every teardown behavior at once: no
      // `detachedSince`/`sandboxKey`, so `listReclaimable` can never surface the
      // run and the reaper can never reclaim it; no `definition.destroy`, so the
      // sandbox leaks; and no detach verdict for core to read.
      //
      // Everything those hooks read is already resolved above: the ensure context
      // (which is all `definition.key` needs), the durability verdict, and the
      // logger. The fields discovered later (`handle`, `watcher`) are ASSIGNED onto
      // this same object as they become available, so the teardown path always
      // sees the most complete state that exists at the moment it runs.
      const state: SandboxRunState = {
        ensureCtx,
        snapshotRenewalGeneration: 0,
        pendingDiffs: [],
        toolHistory: createToolHistoryRecorder(),
        ...(logger ? { logger } : {}),
        ...(durability ? { durability } : {}),
      }
      runState.set(ctx, state)
      if (snapshotLease) {
        state.snapshotLease = snapshotLease
        startSnapshotRenewal(state)
      }

      // MAKE THE RUN FINDABLE BEFORE `ensure`, not after the run finally streams.
      //
      // Chat persistence creates the run record from `onConfig`, which runs after
      // EVERY middleware `setup` — so for the whole of `definition.ensure` (create a
      // sandbox, clone a repo: minutes) the run has no record at all, and
      // `findActiveRun` answers "no active run" for a run that is demonstrably
      // starting. Measured: a status sidebar read straight off `findActiveRun`
      // reported `idle` for 6.5 minutes while the sandbox was being built, and a
      // client returning to the thread in that window had nothing to tell it a run
      // was in flight — so it rendered an empty pane instead of "starting sandbox".
      //
      // A crash in the same window is worse: no record means `listReclaimable` can
      // never surface the run, so the sandbox leaks with no recovery path.
      //
      // `createOrResume` is idempotent and never resurrects a finished run, so
      // persistence's own later call stays correct and simply finds this record.
      if (durability !== undefined) {
        if (durability.attach === true) {
          const entries = await durability.adapter.snapshot()
          const started = new Set<string>()
          const finished = new Set<string>()
          for (const entry of entries) {
            if (entry.chunk.type === EventType.STEP_STARTED) {
              started.add(entry.chunk.stepName)
            } else if (entry.chunk.type === EventType.STEP_FINISHED) {
              finished.add(entry.chunk.stepName)
            }
          }
          if (started.size > 0 || finished.size > 0) {
            state.storedSteps = { started, finished }
          }
        }

        let durableRecordReady = false
        try {
          await durability.runs.createOrResume({
            runId: ctx.runId,
            threadId: ctx.threadId,
            startedAt: Date.now(),
          })
          durableRecordReady = true
        } catch (error) {
          // Best-effort: a store blip must not stop a run that is otherwise fine.
          // The run is simply invisible until persistence's own `onConfig` call.
          logger?.warn('sandbox run record pre-create failed', {
            runId: ctx.runId,
            error,
          })
        }

        // The delivery sink keeps appending after a disconnect, and it never
        // takes this lock. Hold the claim for the whole fresh run so a takeover
        // cannot start a second writer while a tool call leaves the log quiet
        // for longer than `fenceQuietMs`. Take it as soon as the record exists,
        // so a reconnect cannot claim the run first. An attach, and a chat that
        // is already inside a claim, must not take it again: `withLock` is not
        // re-entrant.
        if (
          durableRecordReady &&
          durability.attach !== true &&
          ensureCtx.locks !== undefined &&
          !runDriverClaimHeldLocally(ctx.runId)
        ) {
          state.releaseDriverClaim = await holdRunDriverClaim({
            runs: durability.runs,
            locks: ensureCtx.locks,
            runId: ctx.runId,
            ...(logger === undefined ? {} : { logger }),
          })
          // Core can run `onAbort` while `setup` still waits for the lock.
          if (state.driverClaimEnded === true) releaseDriverClaim(state)
        }

        // NO ATTACH MARKER HERE. A joiner does need a chunk in the log before the
        // harness has emitted anything — an empty log fails every joiner's
        // fast-fail (`memoryStream`'s first-chunk deadline, the client's rejoin
        // connect deadline) and flushes no HTTP headers, so a reload during
        // `ensure` reads a live run as gone. Core does it: a fresh durable producer
        // appends `RUN_ACCEPTED_EVENT` before the producer stream is first pulled,
        // for EVERY durable run rather than only sandboxed ones, and never on an
        // attach. A second marker from here would only land mid-stream in a run
        // that is already producing.

        // STORE THE USER'S TURN NOW, before `ensure` takes minutes.
        //
        // Chat persistence stores it from `onStart`, which runs after every
        // middleware `setup` — so without this the thread holds NOTHING for the
        // whole sandbox build. Measured: a reload during the build asked the server
        // for the conversation and got `{"messages":[],…}`, so the user saw no sign
        // of the message they had just sent, and a second device saw an empty
        // thread.
        //
        // The persistence layer owns WHAT gets stored (see `PendingTurnCapability`):
        // `saveThread` replaces the thread, so deciding the list here would risk
        // deleting the history. Absent when the app wires no persistence, which is
        // simply a run with no transcript to store.
        try {
          await getPendingTurn(ctx, { optional: true })?.snapshot()
        } catch (error) {
          // Best-effort: the run is still worth doing, and `onStart` stores the
          // turn again once setup completes.
          logger?.warn('sandbox pending-turn snapshot failed', {
            runId: ctx.runId,
            error,
          })
        }
      }

      // SUBSCRIBE BEFORE `ensure`, for the same reason the state is registered
      // before it: `ensure` is the minutes-wide await a disconnect actually lands
      // in. Core calls back immediately if the socket has already closed, so
      // subscribing here cannot miss a disconnect that beat us to it.
      //
      // This is what makes a durable run SURVIVE losing its viewer. The only route
      // a disconnect previously had into this middleware was the application
      // mirroring `request.signal` into `chat()`'s `abortController` — which aborts
      // the run, so `chat()` returned right after this `setup` and the harness
      // adapter's `chatStream` was never called: the agent in the sandbox we just
      // spent minutes creating was NEVER LAUNCHED, and no takeover could recover it
      // because an agent that never ran wrote no journal to replay.
      if (durability !== undefined && durability.detachOnDisconnect) {
        getRunDisconnect(ctx, { optional: true })?.subscribe(async () => {
          const snapshotStop = stopSnapshotLease(state, {
            closePortable: true,
          })
          void snapshotStop.catch(() => {})
          // BOOKKEEPING ONLY — the run is still executing. Deliberately absent:
          // `drainWatcher` (would blind a live agent's file events for the whole
          // remainder) and `definition.destroy` (the run is still using the
          // sandbox). Both belong to the terminal hooks, which still run exactly
          // once afterwards.
          //
          // A run with a cancel already recorded is left alone: that is `onAbort`'s
          // path, and stamping `detachedSince` on a deliberately-stopped run would
          // hand it to the reaper as reclaimable work.
          if (await cancelIntent(durability, ctx.runId, false)) {
            await snapshotStop.catch((error: unknown) => {
              state.logger?.warn('sandbox snapshot writer release failed', {
                runId: ctx.runId,
                phase: 'disconnect',
                error,
              })
            })
            return
          }
          if (
            await recordDetach(definition, state, durability, ctx, 'disconnect')
          ) {
            try {
              await snapshotStop
            } catch (error) {
              state.logger?.warn('sandbox snapshot writer release failed', {
                runId: ctx.runId,
                phase: 'disconnect',
                error,
              })
            }
            state.logger?.sandbox(
              'sandbox run detached on disconnect; the run continues',
              { runId: ctx.runId },
            )
          } else {
            await snapshotStop.catch((error: unknown) => {
              state.logger?.warn('sandbox snapshot writer release failed', {
                runId: ctx.runId,
                phase: 'disconnect',
                error,
              })
            })
          }
        })
      }

      // Only a `defineSandbox()` definition can tell created from resumed. A
      // hand-built definition sends no lifecycle events. An attach sends none
      // either: the log already holds the first run's events, and new ones would
      // land in the middle of the replayed stream and break its alignment.
      const lifecycleEvents =
        hasEnsureOutcome(definition) && durability?.attach !== true
      // The `sandbox.status` row of this run. Each emit replaces it, so the
      // client shows one card that goes from `starting` to `ready` or `failed`.
      const statusId = `sandbox-${ctx.runId}`
      const provider = definition.provider.name
      // Core sends the queued snapshot before it rethrows a setup error, so
      // the row does not stay at `starting` after a failed start.
      const emitFailedStatus = (error: unknown) => {
        if (!lifecycleEvents) return
        ctx.emitActivity(sandboxStatusActivity, statusId, {
          status: 'failed',
          provider,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      if (lifecycleEvents) {
        ctx.emitCustomEvent(CUSTOM_EVENT.SANDBOX_STARTING, { provider })
        ctx.emitActivity(sandboxStatusActivity, statusId, {
          status: 'starting',
          provider,
        })
      }
      let outcome: 'resumed' | 'native-restored' | 'created' = 'created'
      let handle: SandboxHandle
      try {
        if (snapshotConfig || lifecycleEvents)
          ({ handle, outcome } = await ensureSandboxWithOutcome(
            definition,
            ensureCtx,
          ))
        else handle = await definition.ensure(ensureCtx)
        state.handle = handle
        state.privateHandle = snapshotConfig ? outcome !== 'resumed' : true
        if (snapshotConfig && outcome !== 'resumed') {
          const head = await snapshotConfig.checkpoints.getHead(ctx.threadId)
          if (head) {
            const checkpoint = await snapshotConfig.checkpoints.get(head)
            if (!checkpoint)
              throw new SandboxCheckpointError(
                'SANDBOX_SNAPSHOT_CHECKPOINT_NOT_FOUND',
                `Checkpoint '${head}' was not found`,
              )
            await restoreSandboxFiles(
              handle,
              {
                blobs: snapshotConfig.persistence.stores.blobs,
                workspaceRoot:
                  definition.workspace?.root ?? DEFAULT_WORKSPACE_ROOT,
              },
              checkpoint,
              snapshotPolicy,
            )
          }
        }
      } catch (error) {
        emitFailedStatus(error)
        await stopSnapshotLease(state).catch(() => {})
        if (state.handle && state.privateHandle)
          await definition.destroy(ensureCtx).catch(() => {})
        throw error
      }
      // MUTATE, don't re-`set`: a disconnect that landed during `ensure` already
      // captured this object.
      state.handle = handle
      if (snapshotConfig) {
        state.snapshotConfig = snapshotConfig
        state.snapshotPolicy = snapshotPolicy
        state.snapshotRuntime = snapshotRuntime
      }
      try {
        provideSandbox(ctx, handle)
        if (definition.policy) provideSandboxPolicy(ctx, definition.policy)

        // Deliberately placed AFTER `logger` is in scope rather than next to the
        // `provideSandboxDurability` call above — there is no logger to warn
        // through until the runtime has been read.
        //
        // `ensureCtx.locks === undefined` counts as in-memory: `defineSandbox`'s
        // `ensure` falls back to a process-lifetime `InMemoryLockStore` when no
        // lock is wired, so an unwired lock has exactly the deficiency being
        // warned about — it is the MOST in-memory case, not an exempt one.
        if (
          durability !== undefined &&
          (ensureCtx.locks === undefined ||
            ensureCtx.locks instanceof InMemoryLockStore)
        ) {
          logger?.warn(
            'sandbox durability is wired over an InMemoryLockStore: run claims are ' +
              'serialized within this process only and the lease never signals loss, ' +
              'so two hosts can drive one run and duplicate its event log. Use a ' +
              'distributed LockStore via withLocks for any multi-replica deploy.',
            { runId: ctx.runId },
          )
        }

        const watchRoot = definition.workspace?.root ?? DEFAULT_WORKSPACE_ROOT
        let baseSha = ''
        try {
          const shaRes = await handle.process.exec('git rev-parse HEAD', {
            cwd: watchRoot,
          })
          if (shaRes.exitCode === 0) {
            baseSha = shaRes.stdout.trim()
            logger?.sandbox('sandbox git baseline captured', {
              root: watchRoot,
              baseSha,
            })
          } else {
            // Non-zero exit: either not a git repository (non-git workspace) or a
            // repo with no commits (no HEAD). Expected, but it silently degrades
            // every subsequent diff to a full-file add-patch, so surface it
            // under `sandbox` (with stderr) rather than leaving nothing to grep.
            logger?.sandbox(
              'sandbox git baseline unavailable (non-zero exit)',
              {
                root: watchRoot,
                exitCode: shaRes.exitCode,
                stderr: shaRes.stderr,
              },
            )
          }
        } catch (error) {
          // exec rejected (git not on PATH, exec seam broken) → baseSha stays ''
          // and accessors fall back, but this is a real anomaly, not a plain
          // non-git workspace, so warn.
          logger?.warn('sandbox git baseline capture failed', {
            root: watchRoot,
            error,
          })
        }

        const workspace = definition.workspace
        if (workspace !== undefined) {
          const virtualRoot = workspace.root ?? DEFAULT_WORKSPACE_ROOT
          const root = resolveHarnessCwd(handle, virtualRoot)
          const workspaceHash = computeWorkspaceHash(workspace)
          const secrets = workspace.secrets
          provideWorkspaceProjection(ctx, {
            skills: workspace.skills ?? [],
            plugins: workspace.plugins ?? [],
            resolveSecret: (ref) => {
              if (secrets === undefined) {
                throw new Error(
                  `resolveSecret: no secrets defined on this workspace (ref: "${ref.__secretName}")`,
                )
              }
              return resolveSecret(secrets, ref)
            },
            markerPath: `${root}/.tanstack-projected-${workspaceHash}`,
            root,
            ...(workspace.scripts !== undefined
              ? { scripts: workspace.scripts }
              : {}),
          })
        }

        const hooks = definition.hooks
        await hooks?.onReady?.(handle)

        const fe = resolveFileEvents(definition.fileEvents)
        // THE SAME array the run state already holds, not a fresh one. The watcher
        // callback below closes over this reference, and `drainWatcher` awaits
        // `state.pendingDiffs` — a second array would silently drop every in-flight
        // diff from the teardown drain.
        const pendingDiffs = state.pendingDiffs
        let watcher: SandboxWatchHandle | undefined
        if (fe.enabled) {
          watcher = await watchWorkspace(handle, {
            onEvent: (event: SandboxFileEvent) => {
              const enriched = buildFileHookEvent(
                handle,
                watchRoot,
                baseSha,
                event,
                logger,
              )
              void dispatchDefinitionHooks(hooks, enriched, logger)
              runtime?.emit(enriched)
              if (fe.diff) {
                pendingDiffs.push(
                  enriched
                    .diff()
                    .then((diff) => {
                      runtime?.emitFileDiff({ path: event.path, diff })
                    })
                    .catch((error: unknown) => {
                      logger?.warn('sandbox file diff emit failed', {
                        path: event.path,
                        error,
                      })
                    }),
                )
              }
            },
            // Watch the SAME root the enrichment layer relativizes against
            // (`buildFileHookEvent(handle, watchRoot, …)` and the `baseSha`
            // capture). Without this the watcher defaults to `/workspace` while
            // enrichment uses `watchRoot`, so a custom `workspace.root` makes the
            // two look at different directories and git pathspecs break.
            root: watchRoot,
            ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
            ...(logger !== undefined ? { logger } : {}),
          })
          logger?.sandbox('sandbox watcher started', {
            root: watchRoot,
            diff: fe.diff,
          })
        }

        // MUTATE the object registered above rather than `set`-ing a second one: an
        // abort that landed mid-setup already captured a reference to it (and may
        // already be draining `pendingDiffs`), so replacing the entry would hand the
        // teardown path a different object than the watcher writes into.
        // `pendingDiffs` needs no copying — it IS `state.pendingDiffs`.
        if (watcher) state.watcher = watcher
        // Sent last, so the sandbox is ready to use (after `onReady` and the
        // watcher) and a later setup failure cannot follow it.
        if (lifecycleEvents) {
          const isResumed =
            outcome === 'resumed' || outcome === 'native-restored'
          ctx.emitCustomEvent(
            isResumed
              ? CUSTOM_EVENT.SANDBOX_RESUMED
              : CUSTOM_EVENT.SANDBOX_CREATED,
            { sandboxId: handle.id, provider: handle.provider },
          )
          // A stop reaches setup only through `ctx.signal`. A provider can
          // ignore that signal, so `ensure` can still return a sandbox. Core
          // then ends the run through `onAbort`, so the row says `failed`.
          if (ctx.signal?.aborted) emitFailedStatus(ctx.signal.reason)
          else
            ctx.emitActivity(sandboxStatusActivity, statusId, {
              status: 'ready',
              provider,
              sandboxId: handle.id,
              resumed: isResumed,
            })
        }
      } catch (error) {
        emitFailedStatus(error)
        await drainWatcher(state, 'error')
        await stopSnapshotLease(state).catch(() => {})
        if (state.privateHandle)
          await definition.destroy(ensureCtx).catch(() => {})
        throw error
      }
    },

    // Keep the recorded tool history OUT of the request to the model. It is stored
    // history for the next turn, it names tools the provider was never given, and one
    // triage-sized run is hundreds of kilobytes — so replaying it is wasteful at best
    // and rejected at worst. Only `providerMessages` loses it. Returning `messages`
    // would replace the engine's transcript, so persistence would save each run
    // without the tool calls of earlier runs.
    onConfig(_ctx, config) {
      const outgoing = config.providerMessages ?? config.messages
      const providerMessages = stripObservedToolCalls(outgoing)
      if (providerMessages.length === outgoing.length) return
      return { providerMessages }
    },

    // The engine re-syncs `middlewareCtx.messages` from its own array once per agent
    // iteration, which drops whatever the recorder appended during the previous
    // iteration's stream. Restoring it here — AFTER that sync — is what makes a
    // multi-iteration run keep its full history without depending on where this
    // middleware sits relative to persistence in the middleware array.
    onIteration(ctx) {
      runState.get(ctx)?.toolHistory.reconcile(ctx)
    },

    // Record the harness's own tool calls as transcript messages. A stored
    // replay chunk is recorded, then dropped: the event log already has it.
    // A replayed interrupt still pauses the run, so it is handled first.
    async onChunk(ctx, chunk) {
      const state = runState.get(ctx)
      state?.toolHistory.observe(chunk, ctx)
      if (
        state &&
        chunk.type === 'RUN_FINISHED' &&
        chunk.outcome?.type === 'interrupt'
      ) {
        state.interrupted = true
        await drainWatcher(state, 'pause')
        await stopSnapshotLease(state, { closePortable: true })
      }
      if (
        state?.storedSteps &&
        (chunk.type === EventType.STEP_STARTED ||
          chunk.type === EventType.STEP_FINISHED)
      ) {
        const set =
          chunk.type === EventType.STEP_STARTED
            ? state.storedSteps.started
            : state.storedSteps.finished
        if (set.delete(chunk.stepName)) {
          return null
        }
      }
      return isStoredReplayChunk(chunk) ? null : undefined
    },

    async onFinish(ctx) {
      const state = runState.get(ctx)
      try {
        // `chat()` also calls `onFinish` when the run pauses at an interrupt. The
        // run is not complete, so keep the sandbox: no after-run snapshot and no
        // `destroyOnComplete`. `onChunk` already stopped the watcher and the lease.
        if (!state || state.interrupted) return
        const { handle, ensureCtx } = state

        // Last chance before persistence writes the transcript. Only matters if a
        // config sync landed after the final tool chunk; the recorder is idempotent, so
        // in the normal case this changes nothing.
        state.toolHistory.reconcile(ctx)

        await drainWatcher(state, 'finish')

        let primaryError: unknown
        try {
          await capturePortableCheckpoint(definition, state, ctx, 'finish')

          const lifecycle = definition.lifecycle

          // `handle` is absent only if `setup` never got past `definition.ensure`, in
          // which case there is no sandbox to snapshot.
          if (
            lifecycle?.snapshot === 'after-run' &&
            handle?.capabilities.snapshots &&
            handle.snapshot
          ) {
            const snapshot = await handle.snapshot(`after-run-${ctx.runId}`)
            const store = ensureCtx.store
            if (store) {
              const key = definition.key(ensureCtx)
              const record = async () => {
                const existing = await store.get(key)
                if (!existing) return undefined
                await store.upsert({
                  ...existing,
                  latestSnapshotId: snapshot.id,
                  updatedAt: Date.now(),
                })
                return existing.latestSnapshotId
              }
              // A provider that deletes replaced snapshots needs the ensure lock
              // here: an overlapping `ensure()` writes back the record it read,
              // which could restore the snapshot id deleted below.
              const replaced = definition.provider.deleteSnapshot
                ? await withSandboxKeyLock(ensureCtx.locks, key, record)
                : await record()
              if (replaced !== snapshot.id)
                await deleteSnapshotQuietly(definition.provider, replaced, {
                  logger: state.logger,
                  meta: { runId: ctx.runId, phase: 'finish' },
                })
            }
          }

          if (lifecycle?.destroyOnComplete) {
            await definition.destroy(ensureCtx)
            await definition.hooks?.onDestroy?.()
          }
        } catch (error) {
          primaryError = error
          if (definition.lifecycle?.destroyOnComplete) {
            try {
              await definition.destroy(ensureCtx)
              await definition.hooks?.onDestroy?.()
            } catch (cleanupError) {
              state.logger?.warn(
                'sandbox destroy after terminal failure failed',
                {
                  runId: ctx.runId,
                  phase: 'finish',
                  error: cleanupError,
                },
              )
            }
          }
        }

        let snapshotCleanupError: unknown
        try {
          await stopSnapshotLease(state, { closePortable: true })
        } catch (error) {
          snapshotCleanupError = error
        }
        if (primaryError !== undefined) {
          if (snapshotCleanupError !== undefined)
            state.logger?.warn('sandbox snapshot writer release failed', {
              runId: ctx.runId,
              phase: 'finish',
              error: snapshotCleanupError,
            })
          throw primaryError
        }
        if (snapshotCleanupError !== undefined) throw snapshotCleanupError
      } finally {
        releaseDriverClaim(state)
      }
    },

    async onAbort(ctx, info: AbortInfo) {
      const state = runState.get(ctx)
      try {
        if (!state) return

        // First on BOTH branches: a diff still in flight must be drained whether
        // the sandbox is about to be destroyed or merely detached, or the final
        // file's diff is dropped.
        await drainWatcher(state, 'abort')
        // Before the lease stops and before any destroy, while the files exist.
        await checkpointFailedRun(definition, state, ctx, 'abort')
        let releaseError: unknown
        try {
          await stopSnapshotLease(state, { closePortable: true })
        } catch (error) {
          releaseError = error
        }

        const durability = state.durability
        const cancelled = await cancelIntent(
          durability,
          ctx.runId,
          info.cancelRequested === true,
        )

        // An already-interrupted run is paused for human input; a deadline
        // expiring after the interrupt preserves the workspace for resume.
        // Explicit cancel still destroys it.
        if (state.interrupted && !cancelled && info.timedOut === true) {
          if (releaseError) throw releaseError
          return
        }

        // A chat({ timeout }) deadline ends an active run terminally (the
        // durable delivery log closes with RUN_ERROR), so destroy the sandbox
        // rather than detaching it while keeping `cancelRequested` false.
        if (
          durability !== undefined &&
          !cancelled &&
          info.timedOut !== true &&
          durability.detachOnDisconnect
        ) {
          // DETACH on the teardown path. Reached when the run is aborted for a
          // reason that is NOT an out-of-band cancel while detachable — a genuine
          // stop from elsewhere, or a host going down. The ordinary disconnect is
          // handled by the disconnect subscriber in `setup`, which does not end the
          // run at all.
          //
          // On a failed record write this branch is ABANDONED for the destroy one
          // below, because a rejection here is the worst shape available: the
          // verdict is unpublished, so core terminalizes the log and records a
          // healthy detached run as failed; `detachedSince`/`sandboxKey` are
          // unwritten, so `listReclaimable` can never surface the run and
          // `reapDetachedRuns` can never reclaim it. A DESTROYED sandbox beats an
          // unreachable one — the same reasoning `drainWatcher` applies to its own
          // guarded `stop()`.
          if (await recordDetach(definition, state, durability, ctx, 'abort')) {
            if (releaseError) throw releaseError
            return
          }
          await definition.destroy(state.ensureCtx)
          await definition.hooks?.onDestroy?.()
          if (releaseError) throw releaseError
          return
        }

        // ALWAYS tear down on an explicit abort, regardless of `destroyOnComplete`.
        // The in-sandbox agent process is not killed by closing its IO stream
        // (e.g. a Docker exec survives client disconnect), so the only reliable way
        // to stop it — and the token/cost drain of its ongoing API calls — is to
        // destroy the sandbox (stop the container/VM). `keepAlive` /
        // `destroyOnComplete:false` governs *successful completion*, never cancel.
        await definition.destroy(state.ensureCtx)
        await definition.hooks?.onDestroy?.()
        if (releaseError) throw releaseError
      } finally {
        releaseDriverClaim(state)
      }
    },

    async onError(ctx, info) {
      const state = runState.get(ctx)
      try {
        if (!state) return

        await drainWatcher(state, 'error')
        // Before the lease stops and before any destroy, while the files exist.
        await checkpointFailedRun(definition, state, ctx, 'error')
        let releaseError: unknown
        try {
          await stopSnapshotLease(state)
        } catch (error) {
          releaseError = error
        }
        await definition.hooks?.onError?.(info.error)

        // On failure, only tear down when the lifecycle says so; otherwise leave
        // the sandbox for a resumed retry.
        if (definition.lifecycle?.destroyOnComplete) {
          await definition.destroy(state.ensureCtx)
          await definition.hooks?.onDestroy?.()
        }
        if (releaseError) throw releaseError
      } finally {
        releaseDriverClaim(state)
      }
    },
  })
}
