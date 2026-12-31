/**
 * The durability seam for a sandboxed run: the option shape `withSandbox` takes,
 * the capability harness adapters read, and the two guards that keep a
 * "durable" run actually recoverable.
 *
 * A run is durable only when BOTH a `RunStore` and a `StreamDurability` are
 * wired, because either alone is useless: a record with no event log cannot be
 * replayed, and a log with no record cannot be found, claimed, or reaped. So the
 * capability exists or it does not — there is no half-configured state, and
 * every existing app (which wires neither) keeps today's behavior untouched.
 */
import { EventType, createCapability } from '@tanstack/ai'
import { isActivityChunk } from '@tanstack/ai/adapter-internals'
import { DEFAULT_JOURNAL_DIR } from './journal'
import { alignToStoredLog, isBridgeCustomChunk } from './align'
import type { JournalOptions } from './runner'
import type { InternalLogger } from '@tanstack/ai/adapter-internals'
import type { RunStore, StreamChunk, StreamDurability } from '@tanstack/ai'

/** `withSandbox(sandbox, { durability })`. */
export interface SandboxDurabilityOptions<TOffset extends string = string> {
  /**
   * Delivery-durable event log for the run. Same key and shape as the
   * transport's `durability.adapter`, so one adapter instance can be handed to
   * both `withSandbox` and `toServerSentEventsResponse`.
   *
   * Generic in the offset type, defaulted to `string`, for the same reason
   * {@link SandboxRunDriverOptions} and {@link ReapOptions} are:
   * `StreamDurability` is INVARIANT in `TOffset` (`read` takes an offset in),
   * so a backend that brands its cursors — `@tanstack/ai-durable-stream`'s
   * `durableStream`, the multi-host production backend the sandbox docs point
   * at — is not assignable to `StreamDurability<string>`. Without the parameter
   * the resume route could be wired with it and the route that STARTS the run
   * could not.
   */
  adapter: StreamDurability<TOffset>
  /** Journal directory inside the sandbox. Defaults to `/tmp/tanstack-runs`. */
  journal?: string
  /**
   * Whether a client disconnect DETACHES (leave the agent running) instead of
   * destroying the sandbox. Defaults to `true` whenever durability is wired,
   * because that is the whole point of wiring it.
   *
   * Set `false` to keep today's destroy-on-disconnect cost profile while still
   * getting resumable DELIVERY (a reload replays the log). An explicit cancel
   * destroys either way.
   */
  detachOnDisconnect?: boolean
  /**
   * Read an EXISTING run's journal instead of starting a new agent. Set by the
   * attach route's `drive()` callback, never by an application's POST handler.
   *
   * This is where `attach` lives, and deliberately NOT on `chat()`: `chat()` is
   * core and must not gain sandbox vocabulary, and the provider options are
   * per-model type state, not per-request lifecycle.
   */
  attach?: boolean
  /** Journal poll interval for providers that cannot follow. */
  pollIntervalMs?: number
  /**
   * How long an ATTACH waits for a live run's journal to appear before failing
   * with a `JournalAttachUnavailableError`. Defaults to
   * `DEFAULT_ATTACH_JOURNAL_WAIT_MS` (10s). Only the wait is configurable: an
   * unknown or terminal runId fails immediately regardless, since no amount of
   * waiting changes either verdict.
   */
  attachWaitMs?: number
}

/**
 * The view of a caller's event log that the capability bus carries.
 *
 * Deliberately NOT the whole `StreamDurability`. `read` is the only member that
 * takes an offset *in*, which is what makes `StreamDurability` invariant in
 * `TOffset` and a branded-cursor backend unassignable to
 * `StreamDurability<string>`. Every other member mentions the offset only in a
 * return position, so this type is a genuine SUPERTYPE of
 * `StreamDurability<TOffset>` for every `TOffset extends string` — which is the
 * one property that lets a single concrete capability instantiation accept a
 * branded backend. `createCapability<T>()` forces exactly one instantiation
 * (the value type is a plain type argument, and TypeScript has no higher-kinded
 * types), so the payload cannot be parameterized the way the *option* above is.
 *
 * Dropping `read` costs nothing, and that is a property of the seam rather than
 * luck: the bus is the JOURNAL/ALIGNMENT seam, and alignment reads the stored
 * prefix through `snapshot()` — never `read()`, which tails an open log forever
 * (see `alignToStoredLog`). Replay *by offset* belongs to the delivery seam,
 * and that seam (`toServerSentEventsResponse`, `sandboxRunDriver`) receives the
 * application's own adapter directly, with its brand intact.
 */
export type SandboxDurabilityLog = Omit<StreamDurability, 'read'>

/**
 * Resolved durability, published on the capability bus by `withSandbox`.
 *
 * Deliberately carries NO detached-run TTL. The only actor that enforces one is
 * `reapDetachedRuns`, which runs from a cron with no chat in flight — so it has
 * no `CapabilityContext` and cannot read this bus at all. A TTL published here
 * could therefore only ever be read by nobody, while the sweep took its own
 * `ReapOptions.detachedRunTtlMs`; the two would silently disagree. The reaper's
 * required option is the single source of truth.
 */
export interface SandboxRunDurability {
  runs: RunStore
  adapter: SandboxDurabilityLog
  journalDir: string
  attach: boolean
  detachOnDisconnect: boolean
  pollIntervalMs?: number
  attachWaitMs?: number
}

/**
 * Provided by `withSandbox` only when a run is genuinely durable (both stores
 * wired). Harness adapters read it with `getOptional` and treat its absence as
 * "no journaling contract to honour", which is exactly today's behavior.
 */
export const SandboxDurabilityCapability =
  createCapability<SandboxRunDurability>()('sandbox-durability')

/** Destructured accessors, matching `./capabilities`. */
export const [getSandboxDurability, provideSandboxDurability] =
  SandboxDurabilityCapability

/**
 * A durable run was started without a caller-supplied `runId`.
 *
 * Thrown rather than defaulted because the failure is otherwise INVISIBLE: an
 * adapter-generated id (`${name}-${Date.now()}-${Math.random()...}`) produces a
 * journal path at `/tmp/tanstack-runs/<id>.ndjson` that no successor host can
 * recompute, so the run streams normally, records normally, and is silently
 * unrecoverable. A loud failure at the start of `chatStream` is strictly better
 * than a run that only reveals itself as non-durable during an incident.
 */
export class DurableRunIdRequiredError extends Error {
  constructor(readonly adapter: string) {
    super(
      `${adapter}: a durable sandboxed run requires a caller-supplied \`runId\`. ` +
        `The journal path and the deterministic message-id generator are both derived from it, ` +
        `so a successor host can only resume a run whose \`runId\` it can recompute. ` +
        `Pass \`runId\` to chat({ ... }), or drop \`runs\`/\`durability\` from withSandbox(...) to run non-durably.`,
    )
    this.name = 'DurableRunIdRequiredError'
  }
}

/**
 * Resolve the `runId` a harness adapter will journal under.
 *
 * Replaces the bare `options.runId ?? this.generateId()` in every harness
 * adapter. The fallback is preserved for non-durable runs — several `chat()`
 * paths pass `runId` as a conditional spread, so `undefined` is reachable and
 * removing the fallback would break them for no benefit.
 *
 * The `durable` check runs BEFORE `fallback()`, and that ordering is load
 * bearing: a generated id must never be minted for a durable run, not even one
 * that is discarded, because the whole point is that no such id can exist.
 */
export function resolveDurableRunId(
  runId: string | undefined,
  options: { durable: boolean; adapter: string; fallback: () => string },
): string {
  if (runId !== undefined && runId.length > 0) return runId
  if (options.durable) throw new DurableRunIdRequiredError(options.adapter)
  return options.fallback()
}

/**
 * An ATTACH was driven into a code path that can never replay a run.
 *
 * The sibling of {@link DurableRunIdRequiredError} that is not about a
 * missing id: here every id is present and the path itself is the problem.
 *
 * `sandboxRunDriver`'s `drive()` re-invokes `chat()` with `attach: true`. On a
 * JOURNALING path that is genuinely a replay — `spawnNdjson` tails the journal
 * the previous host wrote, `awaitAttachableJournal` refuses a hopeless attach up
 * front, and `alignedIfAttaching` suppresses the prefix already delivered. A
 * protocol path with none of those three has no journal to tail and nothing to
 * align against, so `attach: true` does not resume anything: it starts the agent
 * over from scratch against the workspace the first attempt already mutated, and
 * appends its entire output to a log that still holds the first attempt's.
 *
 * Deliberately NOT a `JournalAttachUnavailableError`. That error means "a
 * journal that should exist has not appeared yet" — retryable, scoped to a wait
 * (`attachWaitMs`). This condition is categorically different: the path cannot
 * attach AT ALL, so telling a caller to wait would point it at something that is
 * never coming. A 5xx/501-shaped refusal, not a 504.
 *
 * `reason` names the missing capability in the adapter's own vocabulary (which
 * protocol, which spawn path), because the fix is always to change how the run
 * is spawned or routed, never to retry.
 */
export class DurableAttachNotSupportedError extends Error {
  constructor(
    readonly adapter: string,
    readonly reason: string,
  ) {
    super(
      `${adapter}: this code path cannot ATTACH to an existing durable run (${reason}). ` +
        `It does not journal, so there is no stored output to replay and no alignment to suppress what was already delivered. ` +
        `Proceeding would re-run the agent from scratch against the workspace the previous attempt already modified, and double-append its entire output to the run log. ` +
        `Route the attach through a journaling spawn path, or drop \`runs\`/\`durability\` from withSandbox(...) so the run is never resumed in the first place. ` +
        `This is not a transient condition — unlike \`JournalAttachUnavailableError\`, waiting and retrying can never make it succeed.`,
    )
    this.name = 'DurableAttachNotSupportedError'
  }
}

/**
 * Resolve `withSandbox`'s two durability options into the capability payload, or
 * `undefined` when the app has not opted in.
 *
 * BOTH `runs` and `durability` are required. A half-configured app gets
 * `undefined` **silently** rather than a warning: it has not asked for
 * durability, so there is nothing to warn about, and the resulting behavior
 * (destroy on disconnect, no journal) is exactly today's.
 */
export function resolveSandboxDurability<TOffset extends string = string>(
  options:
    | { runs?: RunStore; durability?: SandboxDurabilityOptions<TOffset> }
    | undefined,
): SandboxRunDurability | undefined {
  const runs = options?.runs
  const durability = options?.durability
  if (runs === undefined || durability === undefined) return undefined
  return {
    runs,
    adapter: durability.adapter,
    journalDir: durability.journal ?? DEFAULT_JOURNAL_DIR,
    attach: durability.attach === true,
    detachOnDisconnect: durability.detachOnDisconnect !== false,
    ...(durability.pollIntervalMs === undefined
      ? {}
      : { pollIntervalMs: durability.pollIntervalMs }),
    ...(durability.attachWaitMs === undefined
      ? {}
      : { attachWaitMs: durability.attachWaitMs }),
  }
}

/**
 * Build the `spawnNdjson` journal option for a run, or `undefined` when the run
 * is not durable — in which case `spawnNdjson` takes its original, unjournaled
 * path (`isJournaled` tests `options.journal !== undefined`, `runner.ts:70-72`)
 * and behavior is byte-identical to a pre-durability run.
 *
 * `JournalOptions.dir` is optional, but this always supplies it: the resolved
 * durability has already defaulted `journalDir`, and a successor host must
 * recompute the same path rather than re-derive the default independently.
 *
 * `runs` and `attachWaitMs` are carried ONLY when attaching, and that is not a
 * micro-optimization: they exist for `awaitAttachableJournal`, which the reader
 * runs on the attach path alone. A fresh run has no journal yet BY DESIGN (its own
 * `journaledCommand` spawn creates it moments later), so handing it a run store
 * would only invite a future change to gate a path where absence proves nothing.
 */
export function journalOptionsFor(
  durability: SandboxRunDurability | undefined,
  runId: string,
): JournalOptions | undefined {
  if (durability === undefined) return undefined
  return {
    runId,
    dir: durability.journalDir,
    attach: durability.attach,
    ...(durability.pollIntervalMs === undefined
      ? {}
      : { pollIntervalMs: durability.pollIntervalMs }),
    ...(durability.attach
      ? {
          runs: durability.runs,
          ...(durability.attachWaitMs === undefined
            ? {}
            : { attachWaitMs: durability.attachWaitMs }),
        }
      : {}),
  }
}

/**
 * Align a harness stream against the run's stored log — but ONLY on an attach.
 *
 * The `attach` guard is not an optimization, it is a CORRECTNESS requirement.
 * `alignToStoredLog` snapshots the log before the first chunk is pulled and
 * treats everything in that snapshot as "already delivered". On a FRESH run that
 * premise is false: if such a run were aligned against a log that already holds
 * entries — a `runId` collision, a retried request — its own chunks would be
 * matched against those entries and silently SUPPRESSED instead of delivered,
 * which is silent data loss rather than a slow path. Aligning only when
 * re-entering an existing run keeps the transform's premise ("this stream is a
 * replay of what is already stored") actually true.
 *
 * The stored log holds two kinds of chunks that a replay cannot reproduce.
 * Alignment skips them as out-of-band instead of throwing:
 *
 * - CUSTOM chunks (`isBridgeCustomChunk`). The log holds the previous host's
 *   MERGED output, with the live bridged-tool events. Without this, a
 *   bridged-tool run could not be taken over at all. Wrap the merge RESULT,
 *   never the pre-merge translator, or the comparison is against a stream the
 *   log never contained.
 * - Activity chunks (`ACTIVITY_SNAPSHOT` and `ACTIVITY_DELTA`). The first host
 *   sent them live, and a replay does not send them again. `withSandbox` sends
 *   the `sandbox.status` rows during setup, but none on an attach. An adapter
 *   sends approval rows for live permission requests and for the decisions in
 *   the run's `approvals`.
 * - Step chunks (`STEP_STARTED` and `STEP_FINISHED`). `chat()` adds them
 *   around each model call, so the log holds them and the adapter replay does
 *   not. `chat()` marks the step events of the replayed prefix, so they are
 *   not sent or stored again. A STEP_STARTED saved with no later stored chunk
 *   is yielded marked, so the next live chunk does not open it again.
 *
 * A skip happens only on a mismatch. If a replay does send the same chunk at
 * the same place, the chunk still matches.
 *
 * A matching stored chunk is yielded marked ({@link isStoredReplayChunk}), not
 * dropped. `chat()` records that prefix into the transcript. `withSandbox`
 * then drops the mark from the public stream, and `pipeToRunLog` does not
 * append it, so the event log still holds the prefix once.
 */
export function alignedIfAttaching(
  chunks: AsyncIterable<StreamChunk>,
  durability: SandboxRunDurability | undefined,
  logger?: InternalLogger,
): AsyncIterable<StreamChunk> {
  if (durability === undefined || !durability.attach) return chunks
  return alignToStoredLog(chunks, {
    durability: durability.adapter,
    isOutOfBand: (chunk) =>
      isBridgeCustomChunk(chunk) ||
      isActivityChunk(chunk) ||
      chunk.type === EventType.STEP_STARTED ||
      chunk.type === EventType.STEP_FINISHED,
    yieldStored: true,
    ...(logger === undefined ? {} : { logger }),
  })
}
