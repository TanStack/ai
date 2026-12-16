/**
 * Mutation planning + execution for the sweep. The sweep builds a plan of
 * `Mutation` objects first (printable in dry-run mode), then executes them
 * through the TanStack Source REST API.
 */

import { ACK_MARKER } from './comments.ts'
import type { SourceClient } from './source.ts'

export const MANAGED_LABELS: Array<{
  name: string
  color: string
  description: string
}> = [
  {
    name: 'waiting-on: maintainer',
    color: 'd93f0b',
    description: 'The ball is in the maintainers’ court',
  },
  {
    name: 'waiting-on: author',
    color: 'fbca04',
    description: 'Waiting for the author to respond or update',
  },
  {
    name: 'ready-to-merge',
    color: '0e8a16',
    description: 'Approved, CI green, no conflicts',
  },
  {
    name: 'merge-conflicts',
    color: 'b60205',
    description: 'Conflicts with the base branch — needs a rebase',
  },
  {
    name: 'needs-repro',
    color: 'e99695',
    description: 'Needs a minimal reproduction before it can be worked on',
  },
  {
    name: 'has-pr',
    color: 'bfd4f2',
    description: 'An open PR references this issue',
  },
]

const MANAGED_LABEL_NAMES = new Set(MANAGED_LABELS.map((l) => l.name))

export type Mutation =
  | { kind: 'request-review'; number: number; reviewer: string }
  | { kind: 'assign'; number: number; assignee: string }
  | { kind: 'comment'; number: number; body: string; note: string }
  | { kind: 'add-labels'; number: number; labels: Array<string> }
  | { kind: 'remove-label'; number: number; label: string }

export function describeMutation(m: Mutation): string {
  switch (m.kind) {
    case 'request-review':
      return `request review #${m.number} → @${m.reviewer}`
    case 'assign':
      return `assign #${m.number} → @${m.assignee}`
    case 'comment':
      return `comment on #${m.number} (${m.note})`
    case 'add-labels':
      return `label #${m.number} + [${m.labels.join(', ')}]`
    case 'remove-label':
      return `label #${m.number} − [${m.label}]`
  }
}

/**
 * Diff an item's current labels against the desired managed labels; labels
 * outside MANAGED_LABELS are never touched.
 */
export function planLabelChanges(
  number: number,
  currentLabels: Array<string>,
  desiredManaged: Array<string>,
): Array<Mutation> {
  const current = new Set(
    currentLabels.filter((l) => MANAGED_LABEL_NAMES.has(l)),
  )
  const desired = new Set(desiredManaged)
  const mutations: Array<Mutation> = []
  const toAdd = [...desired].filter((l) => !current.has(l))
  if (toAdd.length > 0) {
    mutations.push({ kind: 'add-labels', number, labels: toAdd })
  }
  for (const label of current) {
    if (!desired.has(label)) {
      mutations.push({ kind: 'remove-label', number, label })
    }
  }
  return mutations
}

/**
 * Create the managed labels that the repository does not have yet.
 * Throws when the label list cannot be read or a create fails.
 */
export async function ensureManagedLabels(client: SourceClient, repo: string) {
  // Read the list first, as `src label create` does: the forge does not say
  // which status a POST gets for a name that exists, so never send one.
  // ponytail: one GET with no cursor; read every page if the list ever pages.
  const payload = await client.rest('GET', `/repos/${repo}/labels`)
  if (!Array.isArray(payload)) {
    throw new Error(
      `Source REST GET /repos/${repo}/labels -> expected a list, got: ${JSON.stringify(payload).slice(0, 200)}`,
    )
  }
  const labels: Array<unknown> = payload
  const existing = new Set(
    labels.flatMap((label) =>
      typeof label === 'object' &&
      label !== null &&
      'name' in label &&
      typeof label.name === 'string'
        ? [label.name.toLowerCase()]
        : [],
    ),
  )
  const missing = MANAGED_LABELS.filter(
    (label) => !existing.has(label.name.toLowerCase()),
  )
  for (const label of missing) {
    await client.rest('POST', `/repos/${repo}/labels`, label)
  }
}

async function executeOne(client: SourceClient, repo: string, m: Mutation) {
  switch (m.kind) {
    case 'request-review':
      await client.rest('POST', `/repos/${repo}/pulls/${m.number}/reviewers`, {
        add: [m.reviewer],
      })
      break
    case 'assign':
      await client.rest('POST', `/repos/${repo}/issues/${m.number}/assignees`, {
        assignees: [m.assignee],
      })
      break
    case 'comment':
      await client.rest('POST', `/repos/${repo}/issues/${m.number}/comments`, {
        body: m.body,
      })
      break
    case 'add-labels':
      await client.rest('POST', `/repos/${repo}/issues/${m.number}/labels`, {
        labels: m.labels,
      })
      break
    case 'remove-label':
      await client.rest(
        'DELETE',
        `/repos/${repo}/issues/${m.number}/labels/${encodeURIComponent(m.label)}`,
      )
      break
  }
}

/** The HTTP status in a `SourceClient` error (`... -> HTTP 403: ...`), or null. */
function httpStatus(error: unknown) {
  const match =
    error instanceof Error ? /-> HTTP (\d{3})/.exec(error.message) : null
  return match ? Number(match[1]) : null
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface ExecuteOptions {
  /** Pause between mutations, so a long run does not hit the forge's rate limit (429). */
  pacingMs?: number
  sleepImpl?: (ms: number) => Promise<void>
}

export async function executeMutations(
  client: SourceClient,
  repo: string,
  mutations: Array<Mutation>,
  options: ExecuteOptions = {},
) {
  const pacingMs = options.pacingMs ?? 1000
  const sleepImpl = options.sleepImpl ?? sleep
  const assignDenied = new Set<number>()
  for (const [i, m] of mutations.entries()) {
    if (
      m.kind === 'comment' &&
      m.body.includes(ACK_MARKER) &&
      assignDenied.has(m.number)
    ) {
      // The ack names the assignee. Skip it when that assign was forbidden, or the marker blocks a later ack.
      console.warn(
        `  ⚠ [${i + 1}/${mutations.length}] skipped ${describeMutation(m)}: assign was forbidden, so the ack would name someone who is not assigned`,
      )
      continue
    }
    if (i > 0) await sleepImpl(pacingMs)
    try {
      await executeOne(client, repo, m)
    } catch (error) {
      const status = httpStatus(error)
      const isPeopleWrite = m.kind === 'assign' || m.kind === 'request-review'
      if (status === 403 && isPeopleWrite) {
        // A CI run token cannot assign or request reviews yet. Skip this
        // write and go on: comments and labels still land.
        if (m.kind === 'assign') assignDenied.add(m.number)
        console.warn(
          `  ⚠ [${i + 1}/${mutations.length}] skipped ${describeMutation(m)}: the token cannot assign or request reviews (HTTP 403)`,
        )
        continue
      }
      if (status !== 429) throw error
      // Back off once and retry before giving up (an aborted run converges
      // on the next sweep anyway).
      console.log(`  ⏳ rate limited, backing off 60s (${describeMutation(m)})`)
      await sleepImpl(60_000)
      await executeOne(client, repo, m)
    }
    // Per-mutation progress keeps watchdogs (and humans) from presuming death.
    console.log(`  ✔ [${i + 1}/${mutations.length}] ${describeMutation(m)}`)
  }
}
