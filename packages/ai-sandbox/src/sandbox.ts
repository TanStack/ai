/**
 * `defineSandbox()` returns a LAZY controller — it never creates a sandbox at
 * definition time. `withSandbox()` (and advanced users) call `ensure()` to
 * resume-or-create, following: provider.resume → provider.restoreSnapshot →
 * create + bootstrap. The controller folds provider/workspace/policy/lifecycle
 * into a stable instance key and coordinates through the (optional) lock +
 * sandbox stores.
 */
import { bootstrapWorkspace } from './bootstrap'
import { resolveAllSecrets } from './secrets'
import { computeSandboxKey } from './key'
import { deleteSnapshotQuietly } from './snapshot-cleanup'
import { InMemoryLockStore } from '@tanstack/ai/locks'
import type { LockStore } from '@tanstack/ai/locks'
import type { InternalLogger } from '@tanstack/ai/adapter-internals'
import type { SandboxFileHookEvent } from '@tanstack/ai'
import { InMemorySandboxInstanceStore } from './instance-store'
import type {
  SandboxInstanceRecord,
  SandboxInstanceStore,
} from './instance-store'
import type { SandboxHandle, SandboxProvider } from './contracts'
import type { SandboxKeyInput } from './key'
import type { SandboxPolicy } from './policy'
import type { WorkspaceDefinition } from './workspace'

/**
 * Sandbox-scoped hooks declared on `defineSandbox`. File hooks fire for every
 * create/change/delete during a chat run; lifecycle hooks fire server-side.
 */
export interface SandboxHooks {
  onFile?: (e: SandboxFileHookEvent) => void | Promise<void>
  onFileCreate?: (e: SandboxFileHookEvent) => void | Promise<void>
  onFileChange?: (e: SandboxFileHookEvent) => void | Promise<void>
  onFileDelete?: (e: SandboxFileHookEvent) => void | Promise<void>
  onReady?: (handle: SandboxHandle) => void | Promise<void>
  onError?: (err: unknown) => void | Promise<void>
  onDestroy?: () => void | Promise<void>
}

export type ReuseStrategy = 'thread' | 'none'
export type SnapshotStrategy = 'after-setup' | 'after-run' | 'none'

export interface SandboxLifecycle {
  /** `'thread'` resumes one sandbox per thread; `'none'` is fresh per run. */
  reuse?: ReuseStrategy
  /** When to snapshot (provider-permitting). */
  snapshot?: SnapshotStrategy
  /** Hint for how long a provider should keep the sandbox warm between runs. */
  keepAlive?: string
  /** Destroy the sandbox after the run completes. */
  destroyOnComplete?: boolean
  /**
   * Maximum age of a sandbox record before it is discarded and re-created
   * instead of resumed. Accepts `'<n>h'` (hours) or `'<n>m'` (minutes),
   * e.g. `'2h'` or `'30m'`.
   */
  snapshotMaxAge?: string
}

export interface SandboxConfig {
  id: string
  provider: SandboxProvider
  workspace?: WorkspaceDefinition
  policy?: SandboxPolicy
  lifecycle?: SandboxLifecycle
  /** Sandbox-scoped file/lifecycle hooks. */
  hooks?: SandboxHooks
  /** Watch the workspace for file events (default true). `false` disables the
   *  watcher; `{ diff: true }` also emits a per-file `sandbox.file.diff` event. */
  fileEvents?: boolean | { diff?: boolean }
}

/** Context passed to `ensure()` by `withSandbox` (or advanced callers). */
export interface SandboxEnsureContext {
  threadId: string
  runId: string
  /** Persistence seam; falls back to an in-memory store when absent. */
  store?: SandboxInstanceStore
  /** Lock seam; falls back to an in-memory lock when absent. */
  locks?: LockStore
  tenant?: { userId?: string; orgId?: string }
  signal?: AbortSignal
  /** Harness adapter name (`grok-build`, `claude-code`, `codex`, `opencode`). Optional. */
  adapterName?: string
  /**
   * Receives non-fatal anomalies (a failed snapshot delete). `withSandbox`
   * passes the chat runtime's logger.
   */
  logger?: InternalLogger
}

export interface SandboxDefinition {
  readonly id: string
  readonly provider: SandboxProvider
  readonly workspace?: WorkspaceDefinition
  readonly policy?: SandboxPolicy
  readonly lifecycle?: SandboxLifecycle
  /** Sandbox-scoped file/lifecycle hooks. */
  readonly hooks?: SandboxHooks
  /** Watch the workspace for file events (default true). `false` disables the
   *  watcher; `{ diff: true }` also emits a per-file `sandbox.file.diff` event. */
  readonly fileEvents?: boolean | { diff?: boolean }
  /** Compound instance key for a given run context. */
  key: (ctx: SandboxEnsureContext) => string
  /** Resume-or-create the sandbox for this thread/run. */
  ensure: (ctx: SandboxEnsureContext) => Promise<SandboxHandle>
  /** Resume an existing sandbox only. Never creates or restores a sandbox. */
  ensureExisting: (ctx: SandboxEnsureContext) => Promise<SandboxHandle | null>
  /** Tear down the sandbox recorded for this key. */
  destroy: (ctx: SandboxEnsureContext) => Promise<void>
}

export type SandboxEnsureOutcome = {
  handle: SandboxHandle
  outcome: 'resumed' | 'native-restored' | 'created'
}

const outcomeEnsure = new WeakMap<
  object,
  (ctx: SandboxEnsureContext) => Promise<SandboxEnsureOutcome>
>()

interface SandboxEnsureExistingStage {
  key: string
  workspace: WorkspaceDefinition | undefined
  resolvedSecrets: Readonly<Record<string, string>> | undefined
  snapshotMaxAge: string | undefined
  resume: SandboxProvider['resume']
}

const existingEnsure = new WeakMap<
  object,
  (
    ctx: SandboxEnsureContext,
    stage?: SandboxEnsureExistingStage,
  ) => Promise<SandboxHandle | null>
>()

export function stageEnsureExistingSandbox(
  definition: SandboxDefinition,
): (
  ctx: SandboxEnsureContext,
  stage: SandboxEnsureExistingStage,
) => Promise<SandboxHandle | null> {
  const fn = existingEnsure.get(definition)
  if (fn) return (ctx, stage) => fn(ctx, stage)
  const ensureExisting = definition.ensureExisting.bind(definition)
  return (ctx) => ensureExisting(ctx)
}

export function ensureSandboxWithOutcome(
  definition: SandboxDefinition,
  ctx: SandboxEnsureContext,
) {
  const fn = outcomeEnsure.get(definition)
  if (!fn)
    throw new Error(
      'Sandbox snapshot mode requires a definition created by defineSandbox()',
    )
  return fn(ctx)
}

/**
 * True when `definition` was made by `defineSandbox()`, so
 * `ensureSandboxWithOutcome` can tell a created sandbox from a resumed one.
 */
export function hasEnsureOutcome(definition: SandboxDefinition) {
  return outcomeEnsure.has(definition)
}

/**
 * Parse a human-readable duration string into milliseconds.
 * Supports `'<n>h'` (hours) and `'<n>m'` (minutes).
 * Returns `undefined` when the input is undefined or the format is unrecognised.
 */
function parseMaxAgeMs(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const hourMatch = /^(\d+)h$/.exec(value)
  if (hourMatch) return Number(hourMatch[1]) * 60 * 60 * 1000
  const minuteMatch = /^(\d+)m$/.exec(value)
  if (minuteMatch) return Number(minuteMatch[1]) * 60 * 1000
  return undefined
}

/**
 * Bound for the unfenced teardown `destroy` call (see `destroy` below). Long
 * enough that a slow provider API still completes, short enough that a wedged
 * one cannot pin the process forever.
 */
const DESTROY_TIMEOUT_MS = 60 * 1000

// Process-lifetime fallbacks shared across all definitions so concurrent
// ensures for the same key serialize even without an injected store/lock.
const fallbackStore = new InMemorySandboxInstanceStore()
const fallbackLocks = new InMemoryLockStore()

/**
 * Run `fn` under the per-key lock `ensure()` and `ensureExisting()` hold for
 * their read-then-write of the instance record, so another writer of that
 * record cannot interleave with them.
 */
export function withSandboxKeyLock<T>(
  locks: LockStore | undefined,
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  return (locks ?? fallbackLocks).withLock(`sandbox:${key}`, fn)
}

/**
 * Put workspace secrets onto a live handle. Resume and snapshot restore skip
 * bootstrap, so this is the only path that re-injects them after reconnect.
 * Create injects secrets via `provider.create({ env })`, but resume/restore
 * return a handle whose process env is empty unless we set it here. sbx in
 * particular has no Docker Env on resume, so this is the only way secrets
 * come back for that provider.
 */
async function applyWorkspaceSecrets(
  handle: SandboxHandle,
  workspace: WorkspaceDefinition | undefined,
  stagedSecrets?: Readonly<Record<string, string>>,
): Promise<void> {
  if (workspace?.secrets === undefined) return
  const resolved = stagedSecrets ?? resolveAllSecrets(workspace.secrets)
  if (Object.keys(resolved).length === 0) return
  await handle.env.set(resolved)
}

export function defineSandbox(config: SandboxConfig): SandboxDefinition {
  const keyInputFor = (ctx: SandboxEnsureContext): SandboxKeyInput => ({
    threadId:
      config.lifecycle?.reuse === 'none'
        ? `${ctx.threadId}:${ctx.runId}`
        : ctx.threadId,
    sandboxId: config.id,
    providerName: config.provider.name,
    workspace: config.workspace,
    tenant: ctx.tenant,
  })

  function assertReusable(existing: SandboxInstanceRecord): void {
    const fingerprint = config.provider.reuseFingerprint?.(config.policy)
    if (
      fingerprint !== undefined &&
      existing.reuseFingerprint !== fingerprint
    ) {
      throw new Error(
        'Sandbox provider settings changed. Destroy the existing sandbox before reusing this identity.',
      )
    }
  }

  async function releaseUnrecorded(
    store: SandboxInstanceStore,
    key: string,
    handle: SandboxHandle,
    ctx: SandboxEnsureContext,
    snapshotId?: string,
  ): Promise<void> {
    // A store can commit and then reject. Keep resources that the record owns.
    try {
      const recorded = await store.get(key)
      if (recorded?.providerSandboxId !== handle.id) {
        await handle.destroy().catch((error) => {
          ctx.logger?.warn('sandbox destroy failed for unrecorded machine', {
            key,
            providerSandboxId: handle.id,
            error,
          })
        })
      }
      if (recorded?.latestSnapshotId !== snapshotId) {
        await deleteSnapshotQuietly(config.provider, snapshotId, {
          logger: ctx.logger,
        })
      }
    } catch (error) {
      ctx.logger?.warn(
        'sandbox cleanup could not confirm or release unrecorded resources',
        {
          key,
          providerSandboxId: handle.id,
          snapshotId,
          error,
        },
      )
    }
  }

  const ensureWithOutcome = async (
    ctx: SandboxEnsureContext,
  ): Promise<SandboxEnsureOutcome> => {
    const store = ctx.store ?? fallbackStore
    const locks = ctx.locks ?? fallbackLocks
    const key = computeSandboxKey(keyInputFor(ctx))
    const caps = config.provider.capabilities()

    return locks.withLock(`sandbox:${key}`, async () => {
      const effectiveSnapshot: SnapshotStrategy =
        config.lifecycle?.snapshot ?? (caps.snapshots ? 'after-setup' : 'none')
      const maxAgeMs = parseMaxAgeMs(config.lifecycle?.snapshotMaxAge)

      const existing = await store.get(key)
      if (existing) {
        assertReusable(existing)
        // Check whether the record has exceeded snapshotMaxAge; if so,
        // discard and fall through to a fresh create.
        const tooOld =
          maxAgeMs !== undefined && Date.now() - existing.updatedAt > maxAgeMs

        if (!tooOld) {
          // 1) Try to reconnect to the still-running sandbox.
          const resumed = await config.provider.resume({
            id: existing.providerSandboxId,
            signal: ctx.signal,
          })
          if (resumed) {
            await applyWorkspaceSecrets(resumed, config.workspace)
            await store.upsert({
              ...existing,
              latestRunId: ctx.runId,
              updatedAt: Date.now(),
            })
            return { handle: resumed, outcome: 'resumed' }
          }
          // 2) Else restore from the latest snapshot, if supported.
          if (
            existing.latestSnapshotId &&
            caps.snapshots &&
            config.provider.restoreSnapshot
          ) {
            const restored = await config.provider.restoreSnapshot({
              snapshotId: existing.latestSnapshotId,
              workspace: config.workspace,
              policy: config.policy,
              env:
                config.workspace?.secrets !== undefined
                  ? resolveAllSecrets(config.workspace.secrets)
                  : undefined,
              signal: ctx.signal,
            })
            try {
              await applyWorkspaceSecrets(restored, config.workspace)
              await store.upsert({
                ...existing,
                providerSandboxId: restored.id,
                latestRunId: ctx.runId,
                updatedAt: Date.now(),
              })
            } catch (error) {
              await releaseUnrecorded(store, key, restored, ctx)
              throw error
            }
            return { handle: restored, outcome: 'native-restored' }
          }
        }
        // 3) Else fall through and re-create under the same identity
        //    (capability-aware degradation for ephemeral-disk providers, or
        //    snapshotMaxAge TTL exceeded).
      }

      const fingerprint = config.provider.reuseFingerprint?.(config.policy)
      const created = await config.provider.create({
        // Deterministic id so consumers can reconstruct the provider sandbox
        // address from run context (not just from the store record).
        id: key,
        workspace: config.workspace,
        policy: config.policy,
        env:
          config.workspace?.secrets !== undefined
            ? resolveAllSecrets(config.workspace.secrets)
            : undefined,
        signal: ctx.signal,
        adapterName: ctx.adapterName,
      })

      let latestSnapshotId: string | undefined
      try {
        if (config.workspace) {
          await bootstrapWorkspace(created, config.workspace, {
            signal: ctx.signal,
          })
        }
        if (
          effectiveSnapshot === 'after-setup' &&
          caps.snapshots &&
          created.snapshot
        ) {
          latestSnapshotId = (await created.snapshot('after-setup')).id
        }

        await store.upsert({
          key,
          provider: config.provider.name,
          providerSandboxId: created.id,
          ...(fingerprint !== undefined && { reuseFingerprint: fingerprint }),
          latestSnapshotId,
          threadId: ctx.threadId,
          latestRunId: ctx.runId,
          updatedAt: Date.now(),
        })
      } catch (error) {
        await releaseUnrecorded(store, key, created, ctx, latestSnapshotId)
        throw error
      }
      // The re-create replaced the record, so a snapshot it pointed at (a
      // `snapshotMaxAge` expiry, or a provider that could not restore it) is
      // now unreferenced. Some providers reuse a deterministic snapshot name,
      // so an id equal to the new one is the new snapshot, not a stale one.
      if (existing?.latestSnapshotId !== latestSnapshotId)
        await deleteSnapshotQuietly(
          config.provider,
          existing?.latestSnapshotId,
          { logger: ctx.logger, meta: { runId: ctx.runId } },
        )
      return { handle: created, outcome: 'created' }
    })
  }

  const ensure = async (ctx: SandboxEnsureContext): Promise<SandboxHandle> =>
    (await ensureWithOutcome(ctx)).handle

  const ensureExistingWithStage = async (
    ctx: SandboxEnsureContext,
    stage?: SandboxEnsureExistingStage,
  ): Promise<SandboxHandle | null> => {
    const store = ctx.store ?? fallbackStore
    const locks = ctx.locks ?? fallbackLocks
    const key = stage?.key ?? computeSandboxKey(keyInputFor(ctx))
    const workspace = stage?.workspace ?? config.workspace
    const snapshotMaxAge = stage
      ? stage.snapshotMaxAge
      : config.lifecycle?.snapshotMaxAge
    const resume = stage?.resume ?? config.provider.resume.bind(config.provider)
    return locks.withLock(`sandbox:${key}`, async () => {
      const existing = await store.get(key)
      const maxAgeMs = parseMaxAgeMs(snapshotMaxAge)
      if (
        !existing ||
        (maxAgeMs !== undefined && Date.now() - existing.updatedAt > maxAgeMs)
      )
        return null
      assertReusable(existing)
      const resumed = await resume({
        id: existing.providerSandboxId,
        signal: ctx.signal,
      })
      if (!resumed) return null
      await applyWorkspaceSecrets(resumed, workspace, stage?.resolvedSecrets)
      await store.upsert({
        ...existing,
        latestRunId: ctx.runId,
        updatedAt: Date.now(),
      })
      return resumed
    })
  }

  const ensureExisting = (
    ctx: SandboxEnsureContext,
  ): Promise<SandboxHandle | null> => ensureExistingWithStage(ctx)

  const destroy = async (ctx: SandboxEnsureContext): Promise<void> => {
    const store = ctx.store ?? fallbackStore
    const key = computeSandboxKey(keyInputFor(ctx))
    // Returns the snapshot the deleted record named, if any.
    const teardownRecord = async (): Promise<string | undefined> => {
      const existing = await store.get(key)
      if (!existing) return undefined
      /*
       * TEARDOWN IS DELIBERATELY NOT FENCED BY `ctx.signal`.
       *
       * `destroy` runs on every teardown path INCLUDING the one caused by that
       * very signal aborting, so forwarding it hands the provider a signal that is
       * already aborted: a provider that honors it does nothing and returns
       * successfully, and `store.delete` below then removes the only pointer to a
       * live, billed sandbox. `SandboxInstanceStore` has no `list` (see the note
       * at the top of `reclaim.ts`), so that sandbox is unreachable from then on.
       *
       * Same reasoning as `close()` never being fenced by the run claim (see
       * `fenceDurability` in `claim.ts`): cleanup must outlive whatever cancelled
       * the work. A fresh controller with its own bounded timeout keeps the call
       * from hanging forever without letting the caller's abort cancel it.
       */
      const teardown = new AbortController()
      const timer = setTimeout(() => teardown.abort(), DESTROY_TIMEOUT_MS)
      try {
        await config.provider.destroy({
          id: existing.providerSandboxId,
          signal: teardown.signal,
        })
      } finally {
        clearTimeout(timer)
      }
      await store.delete(key)
      return existing.latestSnapshotId
    }
    // A provider that deletes snapshots needs the ensure lock here: an
    // overlapping `ensure()` writes back the record it read, which could
    // re-create a record naming the snapshot deleted below.
    const snapshotId = config.provider.deleteSnapshot
      ? await withSandboxKeyLock(ctx.locks, key, teardownRecord)
      : await teardownRecord()
    // The record was the only reference to its snapshot. Deleted after the
    // record so a failed `store.delete` never leaves it pointing at nothing.
    await deleteSnapshotQuietly(config.provider, snapshotId, {
      logger: ctx.logger,
      meta: { runId: ctx.runId },
    })
  }

  const definition: SandboxDefinition = {
    id: config.id,
    provider: config.provider,
    workspace: config.workspace,
    policy: config.policy,
    lifecycle: config.lifecycle,
    hooks: config.hooks,
    fileEvents: config.fileEvents,
    key: (ctx) => computeSandboxKey(keyInputFor(ctx)),
    ensure,
    ensureExisting,
    destroy,
  }
  outcomeEnsure.set(definition, ensureWithOutcome)
  existingEnsure.set(definition, ensureExistingWithStage)
  return definition
}
