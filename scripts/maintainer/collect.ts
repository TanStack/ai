/**
 * Snapshot collection: reads open PRs, issues and Community discussions (with
 * timelines) and recently closed items from the TanStack Source REST API, and
 * maps them into the shapes in types.ts. Read only: it never writes.
 */

import { isBotLogin } from './config.ts'
import type { SourceClient } from './source.ts'
import type {
  ClosedItem,
  DiscussionItem,
  IssueItem,
  PRItem,
  RepoSnapshot,
  TimelineEvent,
  ToolsetConfig,
} from './types.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const CLOSED_LOOKBACK_DAYS = 14
// ponytail: Source lists closed items by creation, not by close time. An item
// created more than this many days before the lookback and closed inside it is
// missed. Raise the value if old issues get closed in bulk.
const CLOSED_SCAN_DAYS = 365
/** The forge's own account: it syncs heads, moderates and posts agent reviews. */
const FORGE_BOT = 'tanstack-source'
/** Conclusions that fail a head. GitHub's status rollup uses the same set. */
const FAILED_CONCLUSIONS = new Set([
  'failure',
  'error',
  'timed_out',
  'action_required',
  'cancelled',
  'startup_failure',
])

/** An entry of `GET /pulls` or `GET /issues`. Times are epoch ms. */
interface SourceItem {
  number: number
  title: string
  /** open | closed | merged */
  state: string
  author: string | null
  /** Set when an agent wrote the item. */
  agent: unknown
  labels: Array<string>
  assignees: Array<string>
  createdAt: number
  updatedAt: number
  closedAt: number | null
}

interface SourcePull extends SourceItem {
  headSha: string
  draft: boolean
  /** Forge facts; `conflicts` is null when not known. */
  buckets?: { conflicts: boolean | null } | null
}

/** A comment (`comment` set) or an event (`event` set) of an item timeline. */
interface SourceTimelineEntry {
  at: number
  agent: unknown
  event?: string
  actor?: string | null
  comment?: string
  author?: string | null
  /** null for a plain comment, else commented | approved | changes_requested. */
  review?: string | null
  /** Set on a line comment (a comment on a line of the diff). */
  path?: string
  /** On `assigned`. */
  assignees?: Array<string>
  /** On `review_requested`. */
  reviewer?: string
}

/** `GET /issues/{n}`, for issues and pull requests. */
interface SourceItemDetail {
  htmlUrl: string
  body: string | null
  /** Pull requests only: the issues it fixes. */
  fixes?: Array<{ number: number }>
  timeline: Array<SourceTimelineEntry>
  next: string | null
}

/** `GET /pulls/{n}`. `mergeable` is null when the stored facts are stale. */
interface SourcePullDetail {
  reviewRequests: Array<string>
  mergeable: boolean | null
}

/** `GET /pulls/{n}/files`. `files` is null when the diff is not available. */
interface SourcePullFiles {
  files: Array<{ path: string; additions: number; deletions: number }> | null
}

interface SourceCheckRun {
  /** queued | in_progress | completed */
  status: string
  conclusion: string | null
  /** true for a run that a re-run replaced. */
  superseded?: boolean
}

interface SourcePerson {
  username: string
  /** False when the person is below the triage role. */
  active?: boolean
}

interface SourceOwner {
  name: string
  people?: Array<SourcePerson> | null
}

interface SourceCodeowners {
  path: string | null
  rules: Array<{ pattern: string; owners: Array<SourceOwner> }>
}

const CORE_TEAM = '@tanstack/tanstack-core'

/** People of `@TanStack/tanstack-core`. `people` is null unless the token is in the org. */
function coreReviewersOf(rules: SourceCodeowners['rules']) {
  const logins: Array<string> = []
  const seen = new Set<string>()
  for (const rule of rules) {
    for (const owner of rule.owners) {
      if (owner.name.toLowerCase() !== CORE_TEAM) continue
      for (const person of owner.people ?? []) {
        if (person.active === false) continue
        const login = person.username.replace(/^@/, '')
        const key = login.toLowerCase()
        if (login === '' || seen.has(key)) continue
        seen.add(key)
        logins.push(login)
      }
    }
  }
  return logins
}

/** An entry of `GET /discussions?category=`. */
interface SourceDiscussion {
  number: number
  title: string
  /** request | question */
  category: string
  author: string
  voteCount: number
  replyCount: number
  acceptedReplyId: number | null
  createdAt: number
  updatedAt: number
  htmlUrl: string
}

/** `GET /discussions/{n}`; pass `next` back as `?after=`. */
interface SourceDiscussionDetail {
  replies: Array<{ author: string; createdAt: number }>
  next: number | null
}

function iso(ms: number) {
  return new Date(ms).toISOString()
}

function isBot(login: string | null, agent: unknown, config: ToolsetConfig) {
  const byAgent = (agent ?? null) !== null
  return byAgent || login === FORGE_BOT || isBotLogin(login, config)
}

function toTimeline(
  entries: Array<SourceTimelineEntry>,
  author: { login: string | null; isBot: boolean },
  config: ToolsetConfig,
) {
  const events: Array<TimelineEvent> = []
  for (const entry of entries) {
    const at = iso(entry.at)
    if (entry.comment !== undefined) {
      // A line comment is not a reply in the conversation. Its review counts
      // as a separate entry with `review` set.
      if (entry.path !== undefined && !entry.review) continue
      const actor = entry.author ?? null
      const actorIsBot = isBot(actor, entry.agent, config)
      if (entry.review) {
        const reviewState = entry.review.toUpperCase()
        events.push({
          kind: 'review',
          actor,
          isBot: actorIsBot,
          at,
          reviewState,
        })
      } else {
        const body = entry.comment
        events.push({ kind: 'comment', actor, isBot: actorIsBot, at, body })
      }
      continue
    }
    const actor = entry.actor ?? null
    const actorIsBot = isBot(actor, entry.agent, config)
    switch (entry.event) {
      case 'head_updated': {
        // The forge records itself as the actor of a head sync. The push is the author's.
        const isSync = actor === FORGE_BOT
        events.push({
          kind: 'commit',
          actor: isSync ? author.login : actor,
          isBot: isSync ? author.isBot : actorIsBot,
          at,
        })
        break
      }
      case 'assigned': {
        const subjects = entry.assignees ?? []
        for (const subject of subjects) {
          events.push({
            kind: 'assigned',
            actor,
            isBot: actorIsBot,
            at,
            subject,
          })
        }
        break
      }
      case 'review_requested':
        events.push({
          kind: 'review-requested',
          actor,
          isBot: actorIsBot,
          at,
          subject: entry.reviewer ?? null,
        })
        break
      default:
        // Labels, moderation, merges and the other events are not TimelineEvents.
        break
    }
  }
  return events
}

/** The last approve or change request of each human reviewer decides. */
function reviewDecisionOf(timeline: Array<TimelineEvent>) {
  const reviews = timeline
    .filter((e) => e.kind === 'review' && !e.isBot)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const latest = new Map<string, string>()
  for (const review of reviews) {
    const decides =
      review.reviewState === 'APPROVED' ||
      review.reviewState === 'CHANGES_REQUESTED'
    if (review.actor === null || !decides) continue
    latest.set(review.actor.toLowerCase(), review.reviewState ?? '')
  }
  const states = [...latest.values()]
  if (states.includes('CHANGES_REQUESTED')) return 'CHANGES_REQUESTED'
  if (states.includes('APPROVED')) return 'APPROVED'
  return ''
}

/** The PR summary is null when its facts are stale; then use the list's bucket. */
function mergeableOf(
  summary: boolean | null,
  conflicts: boolean | null | undefined,
) {
  const clean = summary ?? (typeof conflicts === 'boolean' ? !conflicts : null)
  if (clean === null) return 'UNKNOWN'
  return clean ? 'MERGEABLE' : 'CONFLICTING'
}

function ciStateOf(runs: Array<SourceCheckRun>) {
  const current = runs.filter((run) => run.superseded !== true)
  if (current.length === 0) return 'unknown'
  const failed = current.some(
    (run) =>
      run.status === 'completed' &&
      FAILED_CONCLUSIONS.has(run.conclusion ?? ''),
  )
  if (failed) return 'failure'
  if (current.some((run) => run.status !== 'completed')) return 'pending'
  return 'success'
}

/**
 * Read the repository of `config.repo` from Source and build the snapshot that
 * the sweep and the scorecard classify.
 *
 * Per open PR it reads the item (timeline), the PR detail, the files and the
 * check runs; per open issue the item; per closed item in the lookback the
 * item, plus the files of a merged PR by a human (routing history). Throws
 * the client's error when a read fails, except the assignee list.
 */
export async function collectSnapshot(
  client: SourceClient,
  config: ToolsetConfig,
  now: Date = new Date(),
): Promise<RepoSnapshot> {
  const slash = config.repo.indexOf('/')
  const owner = config.repo.slice(0, slash)
  const repo = config.repo.slice(slash + 1)
  const base = `/repos/${config.repo}`

  /** GET /issues/{n} with every page of its timeline. */
  async function fetchItem(number: number) {
    const path = `${base}/issues/${number}`
    const item = (await client.rest('GET', path)) as SourceItemDetail
    const timeline = [...item.timeline]
    let next = item.next
    while (next !== null) {
      const cursorPath = `${path}?cursor=${encodeURIComponent(next)}`
      const page = (await client.rest('GET', cursorPath)) as SourceItemDetail
      timeline.push(...page.timeline)
      next = page.next
    }
    return { ...item, timeline }
  }

  async function fetchFiles(number: number) {
    const path = `${base}/pulls/${number}/files`
    const response = (await client.rest('GET', path)) as SourcePullFiles & {
      truncated?: boolean
      tooLarge?: boolean
    }
    const files = response.files ?? []
    // A cut diff still names the paths it returned. Line totals stay null so spam cannot treat it as trivial.
    const complete =
      response.files !== null &&
      response.truncated !== true &&
      response.tooLarge !== true
    return { files, complete }
  }

  async function fetchReplies(number: number) {
    const path = `${base}/discussions/${number}`
    const replies: SourceDiscussionDetail['replies'] = []
    let after: number | null = null
    do {
      const pagePath: string = after === null ? path : `${path}?after=${after}`
      const page = (await client.rest(
        'GET',
        pagePath,
      )) as SourceDiscussionDetail
      replies.push(...page.replies)
      after = page.next
    } while (after !== null)
    return replies
  }

  // The assignee picker needs triage. Only a 403 (the scorecard token) leaves
  // membership unknown. Any other failure still throws.
  let members = new Set<string>()
  let membersKnown = true
  try {
    const assignees = (await client.rest('GET', `${base}/assignees`)) as Array<{
      username: string
    }>
    members = new Set(assignees.map((a) => a.username.toLowerCase()))
  } catch (error) {
    const status =
      error instanceof Error
        ? Number(/-> HTTP (\d{3})/.exec(error.message)?.[1])
        : NaN
    if (status !== 403) throw error
    membersKnown = false
    console.warn(
      `Cannot read the assignees, so membership is unknown and no author is first-time: ${String(error)}`,
    )
  }

  const associations = new Map<string, Promise<string>>()
  async function hasMergedPull(author: string) {
    let merged = false
    await client.paginate<SourceItem>(
      `${base}/pulls?state=closed&author=${encodeURIComponent(author)}`,
      {
        until: (pull) => {
          merged = pull.state === 'merged'
          return merged
        },
      },
    )
    return merged
  }
  /** Cached per author: one closed-PR read per author that is not a member. */
  function associationOf(author: string | null, authorIsBot: boolean) {
    if (author === null || authorIsBot) return Promise.resolve('NONE')
    if (members.has(author.toLowerCase())) return Promise.resolve('MEMBER')
    const cached = associations.get(author)
    if (cached) return cached
    const association = hasMergedPull(author).then((merged) => {
      if (merged) return 'CONTRIBUTOR'
      // Unknown membership must not become the first-time spam signal.
      return membersKnown ? 'FIRST_TIME_CONTRIBUTOR' : 'NONE'
    })
    associations.set(author, association)
    return association
  }

  const ownership = (await client.rest(
    'GET',
    `${base}/codeowners`,
  )) as SourceCodeowners
  if (ownership.path === null) {
    throw new Error('Default-branch CODEOWNERS is missing')
  }
  // route.ts reads CODEOWNERS text, so write the parsed rules back as lines.
  const codeowners = ownership.rules
    .map((rule) => [rule.pattern, ...rule.owners.map((o) => o.name)].join(' '))
    .join('\n')
  const coreReviewers = coreReviewersOf(ownership.rules)

  const openPulls = await client.paginate<SourcePull>(
    `${base}/pulls?state=open`,
  )
  const prs: Array<PRItem> = []
  for (const pull of openPulls) {
    const authorIsBot = isBot(pull.author, pull.agent, config)
    const [item, detail, diff, runs, authorAssociation] = await Promise.all([
      fetchItem(pull.number),
      client.rest(
        'GET',
        `${base}/pulls/${pull.number}`,
      ) as Promise<SourcePullDetail>,
      fetchFiles(pull.number),
      // No CI permission grants jobs:read, so a 403 leaves CI unknown. Any other failure still throws.
      client
        .rest('GET', `${base}/check-runs?sha=${pull.headSha}`)
        .catch((error: unknown) => {
          if (!String(error).includes('-> HTTP 403')) throw error
          return []
        }) as Promise<Array<SourceCheckRun>>,
      associationOf(pull.author, authorIsBot),
    ])
    const timeline = toTimeline(
      item.timeline,
      { login: pull.author, isBot: authorIsBot },
      config,
    )
    prs.push({
      type: 'pr',
      number: pull.number,
      title: pull.title,
      url: item.htmlUrl,
      author: pull.author,
      authorIsBot,
      // ponytail: Source has no user route with an account creation time.
      authorAccountCreatedAt: null,
      authorAssociation,
      createdAt: iso(pull.createdAt),
      updatedAt: iso(pull.updatedAt),
      isDraft: pull.draft,
      mergeable: mergeableOf(detail.mergeable, pull.buckets?.conflicts),
      reviewDecision: reviewDecisionOf(timeline),
      // The PR summary's changedLines is null while its facts are stale, so count the diff.
      // A missing or cut diff is not a 0-line change. Its returned paths still route.
      additions: diff.complete
        ? diff.files.reduce((sum, file) => sum + file.additions, 0)
        : null,
      deletions: diff.complete
        ? diff.files.reduce((sum, file) => sum + file.deletions, 0)
        : null,
      changedFiles: diff.files.length,
      files: diff.files.map((file) => file.path),
      labels: pull.labels,
      assignees: pull.assignees,
      requestedReviewers: detail.reviewRequests,
      ciState: ciStateOf(runs),
      linkedIssues: (item.fixes ?? []).map((fixed) => fixed.number),
      timeline,
    })
  }

  // Source lists pull requests apart from issues, so this list has no PRs.
  const openIssues = await client.paginate<SourceItem>(
    `${base}/issues?state=open`,
  )
  const issues: Array<IssueItem> = []
  for (const issue of openIssues) {
    const authorIsBot = isBot(issue.author, issue.agent, config)
    const item = await fetchItem(issue.number)
    const isMember =
      issue.author !== null && members.has(issue.author.toLowerCase())
    issues.push({
      type: 'issue',
      number: issue.number,
      title: issue.title,
      url: item.htmlUrl,
      author: issue.author,
      authorIsBot,
      // ponytail: nothing reads an issue's association, so skip the closed-PR reads.
      authorAssociation: isMember ? 'MEMBER' : 'NONE',
      createdAt: iso(issue.createdAt),
      updatedAt: iso(issue.updatedAt),
      body: item.body ?? '',
      labels: issue.labels,
      assignees: issue.assignees,
      timeline: toTimeline(
        item.timeline,
        { login: issue.author, isBot: authorIsBot },
        config,
      ),
    })
  }

  const openDiscussions = [
    ...(await client.paginate<SourceDiscussion>(
      `${base}/discussions?category=request&state=open`,
    )),
    ...(await client.paginate<SourceDiscussion>(
      `${base}/discussions?category=question`,
    )),
  ]
  const discussions: Array<DiscussionItem> = []
  for (const discussion of openDiscussions) {
    const replies =
      discussion.replyCount > 0 ? await fetchReplies(discussion.number) : []
    discussions.push({
      type: 'discussion',
      number: discussion.number,
      title: discussion.title,
      url: discussion.htmlUrl,
      author: discussion.author,
      createdAt: iso(discussion.createdAt),
      updatedAt: iso(discussion.updatedAt),
      isAnswered: discussion.acceptedReplyId !== null,
      category: discussion.category,
      upvotes: discussion.voteCount,
      commentCount: discussion.replyCount,
      comments: replies
        .toSorted((a, b) => a.createdAt - b.createdAt)
        .map((reply) => ({
          actor: reply.author,
          isBot: isBot(reply.author, null, config),
          at: iso(reply.createdAt),
        })),
    })
  }

  const sinceMs = now.getTime() - CLOSED_LOOKBACK_DAYS * DAY_MS
  const scanFromMs = sinceMs - CLOSED_SCAN_DAYS * DAY_MS
  const createdBeforeScan = (item: SourceItem) => item.createdAt < scanFromMs
  const closedInLookback = (
    item: SourceItem,
  ): item is SourceItem & { closedAt: number } =>
    item.closedAt !== null && item.closedAt >= sinceMs
  const closedPulls = await client.paginate(`${base}/pulls?state=closed`, {
    until: createdBeforeScan,
  })
  const closedIssues = await client.paginate(`${base}/issues?state=closed`, {
    until: createdBeforeScan,
  })
  const closed = [
    ...closedPulls
      .filter(closedInLookback)
      .map((item) => ({ type: 'pr' as const, item })),
    ...closedIssues
      .filter(closedInLookback)
      .map((item) => ({ type: 'issue' as const, item })),
  ]
  const recentlyClosed: Array<ClosedItem> = []
  for (const { type, item } of closed) {
    const authorIsBot = isBot(item.author, item.agent, config)
    const merged = type === 'pr' && item.state === 'merged'
    // Only merged PRs by humans feed the routing history (route.ts), so only they need files.
    const needsFiles = merged && !authorIsBot
    const [detail, diff] = await Promise.all([
      fetchItem(item.number),
      needsFiles ? fetchFiles(item.number) : { files: [], complete: true },
    ])
    const mergedEvent = detail.timeline.find((e) => e.event === 'merged')
    recentlyClosed.push({
      type,
      number: item.number,
      title: item.title,
      url: detail.htmlUrl,
      author: item.author,
      authorIsBot,
      createdAt: iso(item.createdAt),
      closedAt: iso(item.closedAt),
      mergedAt: merged ? iso(mergedEvent?.at ?? item.closedAt) : null,
      files: diff.files.map((file) => file.path),
      timeline: toTimeline(
        detail.timeline,
        { login: item.author, isBot: authorIsBot },
        config,
      ),
    })
  }

  return {
    owner,
    repo,
    codeowners,
    coreReviewers,
    takenAt: now.toISOString(),
    prs,
    issues,
    discussions,
    recentlyClosed,
  }
}
