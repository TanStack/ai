import {
  interleaveActivityRecords,
  isTerminalRunStatus,
  modelMessagesToUIMessages,
} from '@tanstack/ai'
import type { ModelMessage, TerminalRunStatus, UIMessage } from '@tanstack/ai'
import { isChatOwnedPendingInterrupt } from './interrupt-ownership'
import {
  attachSubagentCards,
  messageRunId,
  withPendingApprovals,
} from './subagent-runs'
import { validateReconstructChatStores } from './types'
import type {
  AIPersistence,
  ChatTranscriptStores,
  MessagePage,
  MessageStore,
} from './types'

const MAX_PAGE_SIZE = 500

/**
 * The JSON body `reconstructChat` returns and a server-authoritative client
 * hydrates from on mount.
 *
 * `messages` is the stored transcript as UI messages (ready to paint).
 * `activeRun` is a cursor to a run still generating for the thread, or `null` —
 * resolved from the STABLE thread id via `stores.runs.findActiveRun`, so the
 * client learns "there is a live run to tail" without ever handling a run id.
 * `interrupts` is the thread's pending human-in-the-loop interrupts (tool
 * approvals, client-tool/generic waits) and the run they paused, or `null` —
 * so a reload (or another device) re-prompts the approval from the SERVER, not
 * from client storage. Resolved via `stores.interrupts.listPending`.
 * `page` is set only when the GET (or `loadChat`) had a valid `limit`.
 * `truncated` is true when older UI messages exist. `cursor` is the opaque
 * `before` token for the next older window.
 */
export interface ReconstructedChat {
  messages: Array<UIMessage>
  activeRun: { runId: string } | null
  interrupts: {
    runId: string
    pending: Array<Record<string, unknown>>
  } | null
  page?: { truncated: false } | { truncated: true; cursor: string }
  /**
   * The thread's finished runs, ascending by `startedAt`. Set only when
   * {@link ReconstructChatOptions.includeRuns} is `true` and the `runs` store
   * implements `listByThread`. Each assistant message of a listed run also
   * gets the timings on `message.metadata.tanstack.run`.
   */
  runs?: Array<{
    runId: string
    status: TerminalRunStatus
    startedAt: number
    finishedAt?: number
  }>
}

export interface ReconstructChatOptions {
  /** Query parameter carrying the thread id. Defaults to `threadId`. */
  param?: string
  /**
   * Add the thread's finished runs, with `startedAt` and `finishedAt`, to the
   * response as `runs`. Needs a `runs` store that implements `listByThread`.
   * Default: `false`.
   */
  includeRuns?: boolean
  /**
   * Authorize access to the requested thread before loading history.
   *
   * ⚠️ Without this, any caller who knows or guesses `?threadId=` receives the
   * full transcript. Multi-user / multi-tenant deployments **must** supply
   * an authorization check (session → owned threads) or resolve a validated
   * thread id in the route and pass it via a custom `param` that only your
   * server sets.
   *
   * Return:
   * - `true` to allow the load
   * - `false` for a default `403` response
   * - a `Response` to return as-is (e.g. `401` with a body)
   */
  authorize?: (
    threadId: string,
    request: Request,
  ) => boolean | Response | Promise<boolean | Response>
}

/**
 * Build the JSON `Response` a server-authoritative client hydrates from on load
 * (see the client-persistence guide). Reads the thread id from the request query
 * (`?threadId=` by default) and returns `{ messages, activeRun, interrupts }`
 * ({@link ReconstructedChat}):
 *
 * - `messages` — the stored transcript as UI messages.
 * - `activeRun` — `{ runId }` if a run is still generating for the thread (so the
 *   client tails it via the durability stream), else `null`. Resolved via the
 *   required `stores.runs.findActiveRun`; `null` when the `runs` store is absent.
 * - `interrupts` — `{ runId, pending }` if the thread has pending human-in-the-loop
 *   interrupts (a paused approval / wait) and the run they paused, else `null`, so
 *   a reload re-prompts the decision from the server. Resolved via the optional
 *   `stores.interrupts.listPending`; `null` when that store is absent.
 *
 * Paging is opt-in. A valid `?limit=` (positive integer, capped at 500) returns
 * the newest window of UI messages plus `page`. `?before=` walks to an older
 * window. Invalid `limit` (`0`, negative, NaN) is ignored and the full
 * transcript is returned. `activeRun` and `interrupts` are never paged.
 *
 * Requires `stores.messages`. Returns an empty transcript with no active run
 * and no interrupts when the thread id is missing or the thread is unknown, so
 * the caller never has to special-case a first load.
 *
 * This helper does **not** enforce tenancy by itself. Pass
 * {@link ReconstructChatOptions.authorize} (or wrap the call in your own
 * session gate) before exposing it on a public route.
 *
 * To get the same data as a plain object (for example in a route loader),
 * use {@link loadChat}.
 *
 * ```ts
 * export async function GET(request: Request) {
 *   return reconstructChat(persistence, request, {
 *     authorize: async (threadId, req) => {
 *       const userId = await getSessionUserId(req)
 *       return userId != null && (await userOwnsThread(userId, threadId))
 *     },
 *   })
 * }
 * ```
 */
export async function reconstructChat(
  persistence: AIPersistence<ChatTranscriptStores>,
  request: Request,
  options?: ReconstructChatOptions,
): Promise<Response> {
  validateReconstructChatStores(persistence)

  const requestUrl = new URL(request.url)
  const param = options?.param ?? 'threadId'
  const threadId = requestUrl.searchParams.get(param) ?? ''
  const rawLimit = requestUrl.searchParams.get('limit')

  if (threadId && options?.authorize) {
    const decision = await options.authorize(threadId, request)
    if (decision instanceof Response) {
      return decision
    }
    if (!decision) {
      return new Response(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        headers: {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        },
      })
    }
  }

  const body = await loadChat(persistence, threadId, {
    limit: rawLimit == null ? undefined : Number(rawLimit),
    before: requestUrl.searchParams.get('before') ?? undefined,
    includeRuns: options?.includeRuns,
  })
  return new Response(JSON.stringify(body), {
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    },
  })
}

/** Options for {@link loadChat}. */
export interface LoadChatOptions {
  /**
   * Return only the newest `limit` UI messages, plus `page`. Must be a
   * positive integer. Values above 500 are capped at 500. Other values
   * (`0`, negative, `NaN`) are ignored and the full transcript is returned.
   * This is the same rule as `?limit=` on `reconstructChat`.
   */
  limit?: number
  /**
   * The `page.cursor` from an earlier result. Loads the window that is older
   * than this cursor. Used only together with `limit`. An empty string is
   * ignored.
   */
  before?: string
  /**
   * Add the thread's finished runs to the result as `runs`. Needs a `runs`
   * store that implements `listByThread`. Default: `false`.
   */
  includeRuns?: boolean
}

/**
 * Load the hydrate data of a server-owned chat as a plain object. The result
 * has the same shape as the JSON body of `reconstructChat`
 * ({@link ReconstructedChat}). Use it where you need data, not a `Response`,
 * for example in an SSR route loader.
 *
 * ⚠️ `loadChat` does **not** check access. It returns the full transcript of
 * any `threadId` you give it. Before you call it, make sure that the current
 * user owns the thread. `reconstructChat` has an `authorize` option for this.
 * `loadChat` does not.
 *
 * Arguments:
 * - `persistence` — the server persistence. Requires `stores.messages`.
 * - `threadId` — the thread to load. An empty string or an unknown thread
 *   gives an empty transcript with no active run and no interrupts.
 * - `options` — optional paging (`limit`, `before`) and `includeRuns`. See
 *   {@link LoadChatOptions}.
 *
 * ```ts
 * export async function loader({ params, request }: LoaderArgs) {
 *   const userId = await getSessionUserId(request)
 *   // loadChat does not check access. Check it here first.
 *   if (userId == null || !(await userOwnsThread(userId, params.threadId))) {
 *     throw new Response('Forbidden', { status: 403 })
 *   }
 *   return loadChat(persistence, params.threadId, { limit: 50 })
 * }
 * ```
 */
export async function loadChat(
  persistence: AIPersistence<ChatTranscriptStores>,
  threadId: string,
  options?: LoadChatOptions,
) {
  validateReconstructChatStores(persistence)
  const messageStore = persistence.stores.messages
  if (!messageStore) {
    // validateReconstructChatStores already throws; this narrows for TypeScript.
    throw new Error('loadChat requires stores.messages.')
  }
  const pageSize = clampPageSize(options?.limit)
  const before = options?.before === '' ? undefined : options?.before

  // Resolve the active run BEFORE reading the transcript. `withPersistence`
  // persists the final transcript BEFORE marking a run complete, so observing
  // "no active run" here guarantees the transcript read below is the FINAL one.
  // Reading them in the other order opens a finish-window race: a fast run that
  // completes between the two reads would return a stale streaming snapshot with
  // `activeRun: null`, leaving the client stuck on the partial (no run to tail).
  const active = threadId
    ? await persistence.stores.runs?.findActiveRun(threadId)
    : null
  const storedActivities =
    threadId === ''
      ? []
      : ((await persistence.stores.activities?.loadActivities(threadId)) ?? [])
  // An activity `index` counts from the start of the full UI transcript, so a
  // thread with activity loads in full and pages after the interleave.
  // ponytail: full load per page for those threads; page activities by index
  // in the store if long threads make this slow.
  let pageAfterInterleave = storedActivities.length > 0
  const loadPage = async (limit: number) =>
    await messageStore.loadThread(threadId, {
      limit,
      ...(before === undefined ? {} : { before }),
    })
  let stored =
    threadId === ''
      ? []
      : pageSize === undefined || pageAfterInterleave
        ? await messageStore.loadThread(threadId)
        : await loadPage(pageSize + 1)
  const fullUi = () =>
    interleaveActivityRecords(
      modelMessagesToUIMessages(threadMessages(stored)),
      storedActivities,
    )
  // A cursor the store minted before the thread had activity is not a UI
  // message id. Page that request through the store, or "load older" gets the
  // same cursor back with an empty page forever.
  if (
    pageAfterInterleave &&
    pageSize !== undefined &&
    before !== undefined &&
    !fullUi().some((message) => message.id === before)
  ) {
    pageAfterInterleave = false
    stored = await loadPage(pageSize + 1)
  }
  // Pending interrupts for the thread, so a reload re-prompts the approval from
  // the server. Each stored `payload` is the full interrupt descriptor the
  // client hydrates; they share the run they paused.
  const pending = threadId
    ? ((await persistence.stores.interrupts?.listPending(threadId)) ?? [])
    : []
  // Prefer chat-owned interrupts for the runId correlation so an older foreign
  // unbound interrupt in the same thread cannot poison newer bound approvals.
  const ownedPending = pending.filter(isChatOwnedPendingInterrupt)
  const activePending = ownedPending.length > 0 ? ownedPending : pending
  const firstPending = activePending[0]
  const isPaging = pageSize !== undefined && threadId !== ''
  const transcript = !isPaging
    ? { messages: fullUi() }
    : pageAfterInterleave
      ? uiWindowBefore(fullUi(), pageSize, before)
      : Array.isArray(stored)
        ? await windowFromArray({
            stored,
            messageStore,
            threadId,
            pageSize,
            before,
          })
        : windowFromMessagePage(stored, pageSize)
  // A call that waits for the user's approval shows it, as live, also before
  // a client marks it from `interrupts`.
  const messages = withPendingApprovals(
    await attachSubagentCards(
      transcript.messages,
      persistence.stores.runs,
      messageStore,
      threadId,
      activePending,
    ),
    activePending.map((record) => record.interruptId),
  )
  const runStore = persistence.stores.runs
  const runs =
    options?.includeRuns && threadId && runStore?.listByThread
      ? (await runStore.listByThread(threadId)).flatMap((run) =>
          isTerminalRunStatus(run.status)
            ? [
                {
                  runId: run.runId,
                  status: run.status,
                  startedAt: run.startedAt,
                  ...(run.finishedAt !== undefined && {
                    finishedAt: run.finishedAt,
                  }),
                },
              ]
            : [],
        )
      : undefined
  const body: ReconstructedChat = {
    messages: runs ? stampRunTimings(messages, runs) : messages,
    activeRun: active ? { runId: active.runId } : null,
    interrupts: firstPending
      ? {
          runId: firstPending.runId,
          pending: activePending.map((record) => record.payload),
        }
      : null,
    ...('page' in transcript ? { page: transcript.page } : {}),
    ...(runs ? { runs } : {}),
  }
  return body
}

/**
 * Write each finished run's timings to `metadata.tanstack.run` on the
 * assistant messages of that run, so a client reads them from the message.
 */
function stampRunTimings(
  messages: Array<UIMessage>,
  runs: NonNullable<ReconstructedChat['runs']>,
): Array<UIMessage> {
  const byId = new Map(runs.map((run) => [run.runId, run]))
  return messages.map((message) => {
    const tanstack = message.metadata?.tanstack
    const runId: unknown = tanstack?.run?.id
    const run =
      message.role === 'assistant' && typeof runId === 'string'
        ? byId.get(runId)
        : undefined
    if (!run) return message
    return {
      ...message,
      metadata: {
        ...message.metadata,
        tanstack: {
          ...tanstack,
          run: {
            id: run.runId,
            startedAt: run.startedAt,
            ...(run.finishedAt !== undefined && { finishedAt: run.finishedAt }),
          },
        },
      },
    }
  })
}

function clampPageSize(limit: number | undefined) {
  if (limit === undefined) return
  const isValidPageSize = Number.isInteger(limit) && limit > 0
  if (!isValidPageSize) return
  return Math.min(limit, MAX_PAGE_SIZE)
}

function threadMessages(
  loaded: Array<ModelMessage> | MessagePage,
): Array<ModelMessage> {
  return Array.isArray(loaded) ? loaded : loaded.messages
}

function completePage() {
  return { truncated: false as const }
}

function truncatedPage(cursor: string) {
  return { truncated: true as const, cursor }
}

function pageFromCursor(cursor: string | undefined) {
  if (cursor === undefined || cursor === '') {
    return completePage()
  }
  return truncatedPage(cursor)
}

/**
 * The newest `pageSize` UI messages. A window that starts at main's answer
 * to a handoff also takes that run's host row just before it: the reload
 * puts the run's cards on the answer and drops the host row, so the two
 * must be on one page.
 */
function newestUiWindow(messages: Array<UIMessage>, pageSize: number) {
  let start = messages.length - pageSize
  if (start > 0 && hostsAnswer(messages[start - 1], messages[start])) start--
  if (start <= 0) {
    return { messages, page: completePage() }
  }
  const uiWindow = messages.slice(start)
  return {
    messages: uiWindow,
    page: pageFromCursor(uiWindow[0]?.id),
  }
}

/** The host row of the run whose answer `answer` is. */
function hostsAnswer(
  host: UIMessage | undefined,
  answer: UIMessage | undefined,
) {
  const runId = host && messageRunId(host)
  return runId !== undefined && answer?.metadata?.tanstack?.run?.id === runId
}

function uiBeforeCursor(messages: Array<UIMessage>, cursor: string) {
  const cut = messages.findIndex((message) => message.id === cursor)
  if (cut === -1) return
  return messages.slice(0, cut)
}

function windowFromMessagePage(page: MessagePage, pageSize: number) {
  const ui = modelMessagesToUIMessages(page.messages)
  // A window that drops rows mints a library cursor: the adapter cursor
  // would skip the dropped rows on the next GET. A window that keeps every
  // row (a handoff's host row joins the answer) keeps the adapter's page.
  const window = ui.length > pageSize ? newestUiWindow(ui, pageSize) : null
  if (window && window.messages.length < ui.length) return window
  return {
    messages: ui,
    page: page.truncated ? pageFromCursor(page.cursor) : completePage(),
  }
}

async function windowFromArray(input: {
  stored: Array<ModelMessage>
  messageStore: MessageStore
  threadId: string
  pageSize: number
  before: string | undefined
}) {
  const { stored, messageStore, threadId, pageSize, before } = input
  if (before === undefined) {
    return newestUiWindow(modelMessagesToUIMessages(stored), pageSize)
  }
  // Array adapters own no cursor. Apply `before` to the full transcript so an
  // adapter that ignored the hint cannot return the same newest page forever.
  const full = threadMessages(await messageStore.loadThread(threadId))
  return uiWindowBefore(modelMessagesToUIMessages(full), pageSize, before)
}

/** Newest window of a full UI transcript, older than `before` when set. */
function uiWindowBefore(
  messages: Array<UIMessage>,
  pageSize: number,
  before: string | undefined,
) {
  if (before === undefined) return newestUiWindow(messages, pageSize)
  const older = uiBeforeCursor(messages, before)
  if (older === undefined) {
    return { messages: [], page: truncatedPage(before) }
  }
  return newestUiWindow(older, pageSize)
}
