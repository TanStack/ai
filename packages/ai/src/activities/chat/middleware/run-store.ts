/**
 * Run lifecycle types — the neutral home for what a "run" is.
 *
 * Shared by `@tanstack/ai-persistence` (which exposes a `runs` store through
 * `withPersistence`) and `@tanstack/ai-sandbox` (whose run driver records run
 * status). Living in core is what lets one `RunRecord` per run be shared by
 * both, instead of each package keeping its own and disagreeing. Same rationale
 * as `LockStore` (`packages/ai/src/locks.ts`), which is likewise a
 * coordination primitive that core owns so that no consumer package has to.
 */
import { createCapability } from './capabilities'
import type { TokenUsage } from '../../../types'

/** A terminal run status: no further events will be appended. */
export type TerminalRunStatus = 'completed' | 'failed' | 'aborted'

/**
 * Lifecycle status of one run (one agent turn within a conversation).
 *
 * `interrupted` is a human-in-the-loop PAUSE that interrupt-resume continues
 * from — it is deliberately NOT terminal, and must never be conflated with
 * `aborted` (an explicit cancellation).
 *
 * The two are now written by different hooks and cannot be confused:
 *
 * - `'interrupted'` is written ONLY by `withPersistence`'s `onInterrupt`, and
 *   carries NO `finishedAt` (a non-terminal status has not finished).
 * - `'aborted'` is written by `withPersistence`'s `onAbort`, and only for an
 *   abort that is an explicit cancel or that is ending the run for good.
 * - A mere client disconnect on a run with durable storage wired writes
 *   NEITHER: the record stays `'running'` and gains `detachedSince`, because the
 *   agent is still running and a later attach can take it over.
 *
 * Intent is never inferred from the abort itself — see `RUN_CANCEL_REASON` and
 * `requestRunCancel` in `../cancel`.
 */
export type RunStatus = 'running' | 'interrupted' | TerminalRunStatus

// A Record keyed by the union is exhaustiveness-checked: adding a member to
// TerminalRunStatus is a compile error here until this map is updated. A
// `Set<RunStatus>` would silently answer `false` for the new member instead.
const TERMINAL: Record<TerminalRunStatus, true> = {
  completed: true,
  failed: true,
  aborted: true,
}

// Same exhaustiveness trick over the FULL union, for {@link isRunStatus}.
const ALL_STATUSES: Record<RunStatus, true> = {
  running: true,
  interrupted: true,
  completed: true,
  failed: true,
  aborted: true,
}

/**
 * Whether `value` is a {@link RunStatus} — the guard a backend validates a row
 * with at DESERIALIZATION.
 *
 * `RunStatus` is a compile-time claim about a storage column. A row arrives as
 * JSON out of D1, a Durable Object, or Postgres, and nothing in the type system
 * checked what that column actually held, so a `RunStore` implementation should
 * run its row's `status` through this before handing the record on. The readers
 * downstream act DESTRUCTIVELY on the answer — `@tanstack/ai-sandbox`'s journal
 * sweep DELETES the journal of a run it believes terminal — so a row that lies
 * about its status is not a display bug.
 */
export function isRunStatus(value: unknown): value is RunStatus {
  return typeof value === 'string' && Object.hasOwn(ALL_STATUSES, value)
}

/**
 * Whether `status` means no further events will be appended. Narrows, so a
 * caller inside the guard can pass `status` where a {@link TerminalRunStatus}
 * is required without a cast.
 *
 * `Object.hasOwn`, never `in`: `in` walks the prototype chain, so a row whose
 * `status` column held `'toString'` or `'constructor'` would be reported
 * terminal. `status` is TYPED `RunStatus`, but every value reaching here comes
 * off a user-implemented {@link RunStore} and the type is only a claim (see
 * {@link isRunStatus}). A false `true` deletes a live run's journal
 * (`@tanstack/ai-sandbox`'s journal sweep), fails its attach as `'terminal-run'`
 * (`attach-preflight`), and refuses to drive it (`stream-to-response.ts`).
 */
export function isTerminalRunStatus(
  status: RunStatus,
): status is TerminalRunStatus {
  return Object.hasOwn(TERMINAL, status)
}

/**
 * Why a run failed.
 *
 * A bare message is an LLM provider's prose: it changes between model
 * versions and cannot be branched on. `code` is what a consumer switches over
 * to decide whether to retry, escalate, or surface a specific UI.
 */
export interface RunError {
  message: string
  /** Stable, machine-branchable classification, when the provider supplies one. */
  code?: string
}

/** Durable bookkeeping for a single run. */
export type RunRecord = RunFields & RunLink & RunLifecycle

type RunLifecycle =
  | { status: 'running' | 'interrupted'; finishedAt?: never; error?: never }
  | { status: 'completed' | 'aborted'; finishedAt: number; error?: never }
  | { status: 'failed'; finishedAt: number; error: RunError }

type RunLink =
  | { parentRunId?: never; subagentRunId?: never; name?: never }
  // A chat child has its own transcript and a name for its card.
  | { parentRunId: string; subagentRunId: string; name: string }
  // A harness agent keeps its child id for recovery, even at the root.
  | {
      kind: 'agent'
      agent: string
      subagentRunId: string
      parentRunId?: string
      name?: never
    }

interface RunFields {
  runId: string
  /**
   * Conversation this run belongs to — the `Scope.threadId`.
   *
   * Generation jobs (a one-shot `generate()` with no conversation) must not
   * reuse this record by faking `threadId = requestId`; they need a separate
   * job store. `withGenerationPersistence` currently does exactly that and
   * labels itself a stopgap — do not copy it.
   *
   * A subagent child record stores `subagent:<subagentRunId>` here, the key of
   * its own transcript, so `findActiveRun` and `listByThread` on the
   * conversation never return children. Use `listByParentRun`.
   */
  threadId: string
  startedAt: number
  usage?: TokenUsage
  /**
   * Compound sandbox key this run was bound to, when it ran in a sandbox.
   * Recorded so a future reclaimer can identify the sandbox to tear down
   * without re-deriving the key. Written by `withSandbox`'s detach path
   * (`onAbort` in `@tanstack/ai-sandbox`'s `middleware.ts`) at the same time as
   * `detachedSince`, when a disconnect leaves the run detached rather than
   * destroying the sandbox. A backend must round-trip this field — see
   * `listReclaimable` below for who eventually reads it.
   */
  sandboxKey?: string
  /**
   * Epoch ms when the last viewer detached; absent while someone is attached.
   * Written by `withSandbox`'s detach path (`onAbort` in `@tanstack/ai-sandbox`'s
   * `middleware.ts`) alongside `sandboxKey`, when a disconnect leaves the
   * agent running rather than tearing the sandbox down. A backend must
   * round-trip this field: `listReclaimable` depends on it, and
   * `@tanstack/ai-sandbox`'s `reapDetachedRuns` sweeps the candidates it
   * surfaces (see that method's doc comment).
   */
  detachedSince?: number
  /**
   * Set by an explicit out-of-band cancel, to be distinguished from a mere
   * client disconnect (the two produce an identical TCP close, so intent is not
   * inferable from the disconnect).
   *
   * Written by `requestRunCancel` and read by `wasCancelRequested` (both in
   * `../cancel`). Deliberately NOT a status: recording intent is not the same as
   * the run having stopped, and only the driver knows when it has.
   */
  cancelRequested?: boolean
  /**
   * Monotonic fencing token for the run's driver. Bumped by each host that
   * successfully claims the run (see `withRunClaim` in `@tanstack/ai-sandbox`),
   * so a superseded host can discover it lost by comparing the stored value
   * against the one it holds.
   *
   * A lock alone cannot provide this: it tells the winner it won, but gives a
   * loser nothing to read. Absent on a run that was never claimed.
   */
  driverEpoch?: number
  /**
   * What kind of work this run is, when a host session recorded it:
   * a chat turn, an agent run, one activity call inside an agent, a user
   * command, or a compaction. Absent on runs recorded by plain `chat()`.
   */
  kind?: RunKind
  /** The activity of a `kind: 'activity'` run (`'image'`, `'chat'`, ...). */
  activity?: string
  /** The agent name of a `kind: 'agent'` run. */
  agent?: string
  /** Terminal result metadata (ids, urls, text). Never media bytes. */
  result?: unknown
  /** Durable artifact references produced by this run. */
  artifacts?: Array<RunArtifactRef>
  /** Who started this run, from the host's `authorize`. */
  principal?: { id: string }
  /**
   * The host that currently drives this run, and when its claim expires. The
   * driver renews `leaseExpiresAt`. Another host may resume the run after it
   * passes. Pairs with `driverEpoch` for fencing.
   */
  leaseOwner?: string
  leaseExpiresAt?: number
  /** Crash-resume data saved at the last model or tool boundary. */
  checkpoint?: RunCheckpoint
}

/** Kinds of work a host session records. */
export type RunKind = 'chat' | 'agent' | 'activity' | 'command' | 'compact'

/** A durable artifact a run produced. */
export interface RunArtifactRef {
  artifactId: string
  name?: string
  mimeType?: string
  url?: string
}

/** What a run saved at its last model or tool boundary. */
export interface RunCheckpoint {
  /** Epoch ms of the checkpoint. */
  at: number
  /** Tools that started but had no result yet at the checkpoint. */
  pendingTools?: Array<{
    toolCallId: string
    name: string
    replay: 'safe' | 'never'
  }>
}

/**
 * Durable store for run lifecycle records.
 *
 * REQUIRED: `createOrResume`, `update`, `get`, `findActiveRun`. Every backend
 * must implement all four — they are what the persistence middleware calls
 * unconditionally. `findActiveRun` is required rather than feature-detected
 * because a backend that has not implemented it is indistinguishable from one
 * whose answer is legitimately `null`, so reconnect would silently do nothing
 * instead of failing at build time. It was optional for exactly one release
 * cycle and cost precisely that.
 *
 * OPTIONAL: `listByThread`, `listByParentRun`, `listReclaimable`. Each serves
 * one higher-level feature (thread history, subagent card reload, reclaim
 * reaping) and callers feature-detect them, degrading when a backend omits
 * them.
 */
export interface RunStore {
  /**
   * Create a run record, or return the existing one unchanged if `runId` is
   * already present.
   *
   * INVARIANT (idempotency): an existing record is returned **unchanged** and
   * the passed `threadId`, `startedAt`, `status`, `parentRunId`,
   * `subagentRunId`, and `name` are ignored. This is what makes resuming a
   * run safe. `status` defaults to `'running'` on first creation. The three
   * link fields are copied only on the first insert.
   */
  createOrResume: (
    input: Pick<
      RunFields,
      | 'runId'
      | 'threadId'
      | 'startedAt'
      | 'kind'
      | 'activity'
      | 'agent'
      | 'principal'
    > &
      RunLink &
      (RunLifecycle | { status?: never; finishedAt?: never; error?: never }),
  ) => Promise<RunRecord>
  /**
   * Patch a record's mutable fields. A resumed run drops its finish time and
   * error. For a terminal status, supply the finish time and any failure
   * details. The memory store timestamps a status-only update itself.
   *
   * INVARIANT: updating an unknown `runId` is a **no-op** — it must not throw
   * and must not create a record.
   */
  update: (
    runId: string,
    patch: Partial<
      Pick<
        RunRecord,
        | 'status'
        | 'finishedAt'
        | 'error'
        | 'usage'
        | 'sandboxKey'
        | 'detachedSince'
        | 'cancelRequested'
        | 'driverEpoch'
        | 'result'
        | 'artifacts'
        | 'leaseOwner'
        | 'leaseExpiresAt'
        | 'checkpoint'
      >
    >,
  ) => Promise<void>
  /** Current record, or null when unknown. */
  get: (runId: string) => Promise<RunRecord | null>
  /**
   * Every run in a conversation, ascending by `startedAt`. OPTIONAL.
   * `reconstructChat` calls it to find the parent runs of children that a
   * tool call started. Without it those cards stay absent on reload.
   * Consumers feature-detect.
   */
  listByThread?: (threadId: string) => Promise<Array<RunRecord>>
  /**
   * Child runs started by `parentRunId`, ascending by `startedAt`.
   * OPTIONAL. `reconstructChat` uses this to put subagent cards back
   * on the parent assistant message. A store that omits it reloads the
   * text and not the cards.
   */
  listByParentRun?: (parentRunId: string) => Promise<Array<RunRecord>>
  /**
   * Runs that may be reclaimed: ALL THREE of `status === 'running'`,
   * `detachedSince` is set, and `detachedSince <= now - ttlMs`. The cutoff is
   * **inclusive** — a run detached at exactly `now - ttlMs` IS reclaimable.
   *
   * OPTIONAL: only needed by a reaper. Consumers feature-detect.
   *
   * `detachedSince` is populated by `withSandbox`'s detach path (see
   * {@link RunRecord.detachedSince}). The sweep over the candidates this
   * surfaces is `@tanstack/ai-sandbox`'s `reapDetachedRuns`: it finalizes a run
   * whose agent already finished, expires one past its TTL, and reclaims the
   * sandbox. That is a function, not a scheduler — the application invokes it
   * (cron, queue, `alarm()`, `waitUntil`) — and a backend that omits this
   * method cannot be reaped at all.
   */
  listReclaimable?: (opts: {
    now: number
    ttlMs: number
  }) => Promise<Array<RunRecord>>
  /**
   * The most recent `'running'` run for `threadId`, or `null` if none is active.
   *
   * REQUIRED. This resolves "does this thread have a live run to attach to?"
   * from the STABLE thread id, which is the durable basis for reconnecting a
   * client (a reload, or the same thread opened on another device) — independent
   * of the ephemeral run id, which a single turn may mint several of. When more
   * than one run is `'running'`, the one with the greatest `startedAt` wins.
   *
   * A backend that stubs this to `null` turns reconnect off silently, because
   * `null` is also the correct answer for an idle thread. A backend with no run
   * lifecycle at all should omit the whole `runs` store instead — capability
   * tiers belong at the store level, not the method level.
   */
  findActiveRun: (threadId: string) => Promise<RunRecord | null>
}

/**
 * Type a {@link RunStore} implementation inline: pass the object and get
 * autocomplete plus contract checking with no separate annotation. Mirrors
 * `defineLock` / `defineSandboxInstanceStore`.
 *
 * The generic return preserves the argument's own type, so an optional method
 * the implementation actually provides stays known-present on the result
 * instead of collapsing back to `| undefined` on the interface.
 */
export function defineRunStore<const T extends RunStore>(store: T): T {
  return store
}

/**
 * Whether the current run can be DETACHED rather than destroyed when its client
 * disconnects — `true` only when some middleware has both a {@link RunStore} and
 * a durable event log wired (`withSandbox`'s `runs` + `durability.adapter`).
 *
 * Lives in core for the same reason `LockStore` does: it is a coordination fact
 * that two consumer packages must agree on, and neither may depend on the other.
 * `@tanstack/ai-sandbox` provides it; `@tanstack/ai-persistence` reads it to
 * decide whether an abort is terminal (`'aborted'`) or a detach (write nothing).
 * A persistence → sandbox import would be a layering inversion.
 *
 * Consumers read it with `{ optional: true }`: absent means "not detachable",
 * which is every app that has not wired durability.
 *
 * Typed `true`, not `boolean`: ABSENCE is the negative, so a published `false`
 * has no meaning — and a consumer that tests PRESENCE rather than the value
 * would read one as "detachable". Narrowing the payload makes that
 * unrepresentable instead of merely undocumented.
 */
export const DetachableRunCapability =
  createCapability<true>()('detachable-run')

/**
 * Destructured accessors: `getDetachableRun(ctx, { optional: true })` /
 * `provideDetachableRun(ctx, true)`.
 */
export const [getDetachableRun, provideDetachableRun] = DetachableRunCapability

/**
 * Whether this run's teardown DID detach — the disconnect was survived, the
 * agent is still working, and a later attach can take the run over.
 *
 * The past-tense counterpart of {@link DetachableRunCapability}, and the two must
 * not be confused:
 *
 * - **detachABLE** is published at `setup`, and only says a disconnect *may* be
 *   survived (a `RunStore` and a durable log are wired).
 * - **detachED** is published on the ABORT path, by the middleware that actually
 *   makes the call — `withSandbox`'s `onAbort`, which is the only actor that has
 *   resolved BOTH out-of-band cancel bands (`AbortInfo.cancelRequested` and
 *   `wasCancelRequested` on the record) and `detachOnDisconnect`. An explicit
 *   cancel, a non-detachable disconnect, an error, and a normal finish all leave
 *   it unpublished.
 *
 * Its consumer is the durable DELIVERY sink in `stream-to-response.ts`: a
 * detached run's log must stay OPEN and un-terminalized so the takeover can
 * continue it (see `wasRunDetached` in `../../../delivery-detach`). Reading it
 * is safe and race-free only because a `for await` over the chat stream awaits
 * the generator's `return()` — and therefore the whole `onAbort` chain — before
 * the sink's own `finally` runs.
 *
 * Read with `{ optional: true }`: absent means "not detached", which is every
 * other exit path and every app that has not wired durability.
 *
 * Typed `true`, not `boolean`, for the same reason as
 * {@link DetachableRunCapability}: absence is the only negative, so publishing
 * `false` must not be representable.
 */
export const RunDetachedCapability = createCapability<true>()('run-detached')

/**
 * Destructured accessors: `getRunDetached(ctx, { optional: true })` /
 * `provideRunDetached(ctx, true)`.
 */
export const [getRunDetached, provideRunDetached] = RunDetachedCapability

/** A new record, before the first update. */
export function createRunRecord(
  input: Parameters<RunStore['createOrResume']>[0],
): RunRecord {
  return input.status === undefined
    ? { ...input, status: 'running' }
    : { ...input }
}

/** Apply a store patch without carrying terminal fields into a resumed run. */
export function updateRunRecord(
  run: RunRecord,
  patch: Parameters<RunStore['update']>[1],
  now: () => number = Date.now,
): RunRecord {
  const { status, finishedAt: end, error, ...fields } = { ...run, ...patch }
  if (status === 'running' || status === 'interrupted')
    return { ...fields, status }

  // RunStore.update also accepts a status alone. Keep the existing time on
  // a later metadata patch and record the first terminal write otherwise.
  const finishedAt = end ?? now()
  if (status !== 'failed') return { ...fields, status, finishedAt }
  return {
    ...fields,
    status,
    finishedAt,
    error: error ?? { message: 'The run failed without error details.' },
  }
}

export interface InMemoryRunStoreOptions {
  /** Cap on stored runs. Only terminal runs can be evicted, oldest first. */
  maxRuns?: number
}

/** In-memory {@link RunStore}. Single process only. */
export class InMemoryRunStore implements RunStore {
  private readonly runs = new Map<string, RunRecord>()
  private readonly byThread = new Map<string, Set<string>>()
  private readonly byParentRun = new Map<string, Set<string>>()
  private readonly activeByThread = new Map<string, Set<string>>()

  private addToIndex(
    index: Map<string, Set<string>>,
    key: string,
    runId: string,
  ): void {
    let bucket = index.get(key)
    if (!bucket) {
      bucket = new Set()
      index.set(key, bucket)
    }
    bucket.add(runId)
  }

  private removeFromIndex(
    index: Map<string, Set<string>>,
    key: string,
    runId: string,
  ): void {
    const bucket = index.get(key)
    if (!bucket) return
    bucket.delete(runId)
    if (bucket.size === 0) index.delete(key)
  }

  private readonly maxRuns: number | undefined

  constructor(options: InMemoryRunStoreOptions = {}) {
    this.maxRuns = options.maxRuns
  }

  private evictTerminalIfNeeded(): void {
    if (this.maxRuns === undefined || this.runs.size <= this.maxRuns) return
    for (const [id, run] of this.runs) {
      if (this.runs.size <= this.maxRuns) break
      if (!isTerminalRunStatus(run.status)) continue
      this.runs.delete(id)
      this.removeFromIndex(this.byThread, run.threadId, id)
      if (run.parentRunId !== undefined) {
        this.removeFromIndex(this.byParentRun, run.parentRunId, id)
      }
    }
  }

  createOrResume(
    input: Parameters<RunStore['createOrResume']>[0],
  ): Promise<RunRecord> {
    const existing = this.runs.get(input.runId)
    if (existing) return Promise.resolve(existing)
    const record = createRunRecord(input)
    this.runs.set(record.runId, record)
    this.addToIndex(this.byThread, record.threadId, record.runId)
    if (record.status === 'running') {
      this.addToIndex(this.activeByThread, record.threadId, record.runId)
    }
    if (record.parentRunId !== undefined) {
      this.addToIndex(this.byParentRun, record.parentRunId, record.runId)
    }
    this.evictTerminalIfNeeded()
    return Promise.resolve(record)
  }

  update(
    runId: string,
    patch: Parameters<RunStore['update']>[1],
  ): Promise<void> {
    const existing = this.runs.get(runId)
    if (existing) {
      const next = updateRunRecord(existing, patch)
      this.runs.set(runId, next)
      if (existing.threadId !== next.threadId) {
        this.removeFromIndex(this.byThread, existing.threadId, runId)
        this.addToIndex(this.byThread, next.threadId, runId)
        if (existing.status === 'running') {
          this.removeFromIndex(this.activeByThread, existing.threadId, runId)
        }
        if (next.status === 'running') {
          this.addToIndex(this.activeByThread, next.threadId, runId)
        }
      } else if (existing.status !== next.status) {
        if (next.status === 'running') {
          this.addToIndex(this.activeByThread, next.threadId, runId)
        } else {
          this.removeFromIndex(this.activeByThread, next.threadId, runId)
        }
      }
      if (existing.parentRunId !== next.parentRunId) {
        if (existing.parentRunId !== undefined) {
          this.removeFromIndex(this.byParentRun, existing.parentRunId, runId)
        }
        if (next.parentRunId !== undefined) {
          this.addToIndex(this.byParentRun, next.parentRunId, runId)
        }
      }
      this.evictTerminalIfNeeded()
    }
    return Promise.resolve()
  }

  get(runId: string): Promise<RunRecord | null> {
    return Promise.resolve(this.runs.get(runId) ?? null)
  }

  listByThread(threadId: string): Promise<Array<RunRecord>> {
    const ids = this.byThread.get(threadId)
    if (!ids || ids.size === 0) return Promise.resolve([])
    const matching: Array<RunRecord> = []
    for (const id of ids) {
      const run = this.runs.get(id)
      if (run) matching.push(run)
    }
    matching.sort((a, b) => a.startedAt - b.startedAt)
    return Promise.resolve(matching)
  }

  listByParentRun(parentRunId: string): Promise<Array<RunRecord>> {
    const ids = this.byParentRun.get(parentRunId)
    if (!ids || ids.size === 0) return Promise.resolve([])
    const matching: Array<RunRecord> = []
    for (const id of ids) {
      const run = this.runs.get(id)
      if (run) matching.push(run)
    }
    matching.sort((a, b) => a.startedAt - b.startedAt)
    return Promise.resolve(matching)
  }

  listReclaimable(opts: {
    now: number
    ttlMs: number
  }): Promise<Array<RunRecord>> {
    const cutoff = opts.now - opts.ttlMs
    const matching: Array<RunRecord> = []
    for (const ids of this.activeByThread.values()) {
      for (const id of ids) {
        const run = this.runs.get(id)
        if (
          run &&
          run.status === 'running' &&
          run.detachedSince !== undefined &&
          run.detachedSince <= cutoff
        ) {
          matching.push(run)
        }
      }
    }
    return Promise.resolve(matching)
  }

  findActiveRun(threadId: string): Promise<RunRecord | null> {
    const ids = this.activeByThread.get(threadId)
    if (!ids || ids.size === 0) return Promise.resolve(null)
    let active: RunRecord | null = null
    for (const id of ids) {
      const run = this.runs.get(id)
      if (!run || run.status !== 'running') continue
      if (active === null || run.startedAt > active.startedAt) active = run
    }
    return Promise.resolve(active)
  }
}
