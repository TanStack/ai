import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import {
  MANAGED_LABELS,
  ensureManagedLabels,
  executeMutations,
  planLabelChanges,
} from './actions.ts'
import { ACK_MARKER, REPRO_MARKER, buildAckComment } from './comments.ts'
import { classifyAll, classifyPR } from './classify.ts'
import { collectSnapshot } from './collect.ts'
import { buildScorecardEmbeds } from './discord.ts'
import { computeScorecard } from './metrics.ts'
import { createSourceClient } from './source.ts'
import { planSweep } from './sweep.ts'
import {
  NOW,
  review,
  comment,
  config,
  daysAgo,
  hoursAgo,
  makeIssue,
  makePR,
} from './fixtures.ts'
import type { RepoSnapshot } from './types.ts'

function makeSnapshot(overrides: Partial<RepoSnapshot> = {}): RepoSnapshot {
  return {
    codeowners: '',
    coreReviewers: [],
    owner: 'TanStack',
    repo: 'ai',
    takenAt: NOW.toISOString(),
    prs: [],
    issues: [],
    discussions: [],
    recentlyClosed: [],
    ...overrides,
  }
}

describe('planSweep', () => {
  it('assigns, acks, and labels a fresh unassigned PR', () => {
    const snapshot = makeSnapshot({
      prs: [makePR({ files: ['packages/ai-sandbox/src/x.ts'] })],
    })
    const plan = planSweep(snapshot, config)
    const kinds = plan.mutations.map((m) => m.kind)
    expect(kinds).toContain('assign')
    expect(plan.mutations).toContainEqual({
      kind: 'request-review',
      number: 100,
      reviewer: 'tom',
    })
    expect(kinds).toContain('comment')
    expect(kinds).toContain('add-labels')

    const assign = plan.mutations.find((m) => m.kind === 'assign')
    expect(assign).toMatchObject({ number: 100, assignee: 'tom' })
    const ack = plan.mutations.find((m) => m.kind === 'comment')
    expect(ack && 'body' in ack && ack.body).toContain(ACK_MARKER)
    expect(ack && 'body' in ack && ack.body).toContain('@tom')
  })

  it('is idempotent: assigned + already-acked + correctly-labeled PR → no mutations', () => {
    const snapshot = makeSnapshot({
      prs: [
        makePR({
          assignees: ['alem'],
          requestedReviewers: ['ALEM'],
          labels: ['waiting-on: maintainer'],
          timeline: [
            comment(
              'github-actions[bot]',
              daysAgo(1),
              `hi\n${ACK_MARKER}`,
              true,
            ),
          ],
        }),
      ],
    })
    expect(planSweep(snapshot, config).mutations).toHaveLength(0)
  })

  it('leaves suspected-spam PRs completely untouched', () => {
    const snapshot = makeSnapshot({
      prs: [
        makePR({
          authorAccountCreatedAt: daysAgo(3),
          additions: 1,
          deletions: 1,
          linkedIssues: [],
          authorAssociation: 'NONE',
        }),
      ],
    })
    const plan = planSweep(snapshot, config)
    expect(plan.mutations).toHaveLength(0)
    expect(plan.skippedAsSpam).toEqual([100])
  })

  it('skips drafts and bot PRs', () => {
    const snapshot = makeSnapshot({
      prs: [
        makePR({ number: 1, isDraft: true }),
        makePR({ number: 2, author: 'renovate[bot]', authorIsBot: true }),
      ],
    })
    expect(planSweep(snapshot, config).mutations).toHaveLength(0)
  })

  it('still assigns, acks, labels and requests review when line counts are null', () => {
    const snapshot = makeSnapshot({
      prs: [makePR({ additions: null, deletions: null })],
    })
    const plan = planSweep(snapshot, config)
    expect(plan.skippedAsSpam).toEqual([])
    const kinds = plan.mutations.map((m) => m.kind)
    expect(kinds).toContain('assign')
    expect(kinds).toContain('request-review')
    expect(kinds).toContain('comment')
    expect(kinds).toContain('add-labels')
  })

  it('plans no mutations when line counts are null and files are empty', () => {
    const snapshot = makeSnapshot({
      prs: [makePR({ additions: null, deletions: null, files: [] })],
    })
    expect(planSweep(snapshot, config).mutations).toHaveLength(0)
  })

  it('assigns roster-authored PRs to someone else without acking', () => {
    const snapshot = makeSnapshot({
      prs: [
        makePR({
          author: 'tom',
          authorAssociation: 'COLLABORATOR',
          files: ['packages/ai-sandbox/src/x.ts'],
        }),
      ],
    })
    const plan = planSweep(snapshot, config)
    const assign = plan.mutations.find((m) => m.kind === 'assign')
    expect(assign && 'assignee' in assign && assign.assignee).not.toBe('tom')
    expect(plan.mutations.some((m) => m.kind === 'comment')).toBe(false)
  })

  it('asks for a repro once, labels needs-repro and has-pr', () => {
    const snapshot = makeSnapshot({
      prs: [makePR({ linkedIssues: [200], assignees: ['alem'] })],
      issues: [
        makeIssue({ body: 'no links or code here', assignees: ['alem'] }),
      ],
    })
    const plan = planSweep(snapshot, config)
    const reproComment = plan.mutations.find(
      (m) => m.kind === 'comment' && m.body.includes(REPRO_MARKER),
    )
    expect(reproComment).toBeDefined()
    const labels = plan.mutations.find(
      (m) => m.kind === 'add-labels' && m.number === 200,
    )
    expect(labels && 'labels' in labels && labels.labels).toEqual(
      expect.arrayContaining(['needs-repro', 'has-pr']),
    )

    // second sweep: repro comment already present → no repeat
    const acked = makeSnapshot({
      prs: snapshot.prs,
      issues: [
        makeIssue({
          body: 'no links or code here',
          assignees: ['alem'],
          labels: ['needs-repro', 'has-pr', 'waiting-on: maintainer'],
          timeline: [
            comment(
              'github-actions[bot]',
              hoursAgo(3),
              `x\n${REPRO_MARKER}`,
              true,
            ),
          ],
        }),
      ],
    })
    const second = planSweep(acked, config)
    expect(
      second.mutations.filter((m) => m.kind === 'comment' && m.number === 200),
    ).toHaveLength(0)
  })

  it('caps comments per run and reports the overflow', () => {
    const tinyCap = { ...config, maxCommentsPerRun: 2 }
    const snapshot = makeSnapshot({
      prs: [1, 2, 3, 4].map((n) => makePR({ number: n, assignees: ['alem'] })),
    })
    const plan = planSweep(snapshot, tinyCap)
    expect(plan.mutations.filter((m) => m.kind === 'comment')).toHaveLength(2)
    expect(plan.commentsSuppressedByCap).toBe(2)
  })

  it('assigns a PR to the roster assignee of the issue it closes, ahead of core review', () => {
    const roster = {
      ...config,
      maintainers: config.maintainers.map((m) =>
        m.github === 'alem' ? { ...m, github: 'AlemTuzlak' } : m,
      ),
    }
    const snapshot = makeSnapshot({
      codeowners: 'scripts/ @TanStack/tanstack-core',
      prs: [
        makePR({
          number: 99,
          files: ['scripts/a.ts'],
          linkedIssues: [200],
        }),
      ],
      issues: [makeIssue({ number: 200, assignees: ['jack'] })],
    })
    const assign = planSweep(snapshot, roster).mutations.find(
      (m) => m.kind === 'assign' && m.number === 99,
    )
    expect(assign).toEqual({
      kind: 'assign',
      number: 99,
      assignee: 'jack',
    })
  })

  it('routes normally when the closed issue assignee authored the PR', () => {
    const roster = {
      ...config,
      maintainers: config.maintainers.map((m) =>
        m.github === 'alem' ? { ...m, github: 'AlemTuzlak' } : m,
      ),
    }
    const snapshot = makeSnapshot({
      codeowners: 'scripts/ @TanStack/tanstack-core',
      prs: [
        makePR({
          number: 99,
          author: 'jack',
          files: ['scripts/a.ts'],
          linkedIssues: [200],
        }),
      ],
      issues: [makeIssue({ number: 200, assignees: ['jack'] })],
    })
    const assign = planSweep(snapshot, roster).mutations.find(
      (m) => m.kind === 'assign' && m.number === 99,
    )
    expect(assign).toEqual({
      kind: 'assign',
      number: 99,
      assignee: 'AlemTuzlak',
    })
  })

  it('spreads fallback assignments across maintainers', () => {
    const snapshot = makeSnapshot({
      prs: [11, 12, 13].map((n) => makePR({ number: n, files: ['README.md'] })),
    })
    const plan = planSweep(snapshot, config)
    const assignees = plan.mutations
      .filter((m) => m.kind === 'assign')
      .map((m) => (m as { assignee: string }).assignee)
    expect(new Set(assignees).size).toBeGreaterThan(1)
  })
})

describe('planLabelChanges', () => {
  it('only touches managed labels', () => {
    const mutations = planLabelChanges(
      1,
      ['bug', 'waiting-on: author', 'help wanted'],
      ['waiting-on: maintainer'],
    )
    expect(mutations).toEqual([
      { kind: 'add-labels', number: 1, labels: ['waiting-on: maintainer'] },
      { kind: 'remove-label', number: 1, label: 'waiting-on: author' },
    ])
  })

  it('produces nothing when labels already match', () => {
    expect(
      planLabelChanges(1, ['bug', 'ready-to-merge'], ['ready-to-merge']),
    ).toEqual([])
  })
})

describe('buildAckComment', () => {
  it('renders warnings for missing changeset/E2E and conflicts', () => {
    const t = classifyPR(
      makePR({
        files: ['packages/ai/src/core/chat.ts'],
        mergeable: 'CONFLICTING',
      }),
      config,
      NOW,
    )
    const body = buildAckComment(t, 'alem')
    expect(body).toContain('⚠️ No changeset found')
    expect(body).toContain('⚠️ No E2E test changes')
    expect(body).toContain('⚠️ Merge conflicts')
    expect(body).toContain('✅ CI passing')
    expect(body).toContain(ACK_MARKER)
  })
})

describe('routing and review requests', () => {
  it('routes core PRs first and balances PR/issue loads separately above the old caps', () => {
    const roster = {
      ...config,
      maintainers: config.maintainers.map((m) => ({
        ...m,
        github: m.github === 'alem' ? 'AlemTuzlak' : m.github,
        maxOpenAssignments: 0,
      })),
    }
    const snapshot = makeSnapshot({
      codeowners: 'scripts/ @TanStack/tanstack-core',
      prs: [
        makePR({ number: 1, files: ['README.md'] }),
        makePR({ number: 99, files: ['scripts/a.ts'] }),
        ...Array.from({ length: 10 }, (_, i) =>
          makePR({ number: 100 + i, files: ['README.md'] }),
        ),
      ],
      issues: Array.from({ length: 12 }, (_, i) =>
        makeIssue({ number: 200 + i, body: 'ai-sandbox', title: 'ai-sandbox' }),
      ),
    })
    const assignments = planSweep(snapshot, roster).mutations.filter(
      (m) => m.kind === 'assign',
    )
    expect(assignments).toHaveLength(24)
    expect(assignments[0]).toEqual({
      kind: 'assign',
      number: 99,
      assignee: 'AlemTuzlak',
    })
    for (const isPR of [true, false]) {
      const counts = roster.maintainers.map(
        (m) =>
          assignments.filter(
            (a) => a.number < 200 === isPR && a.assignee === m.github,
          ).length,
      )
      expect(counts).toEqual([4, 4, 4])
    }
  })

  it('requests tanstack-core people on a core-owned PR and skips the author', () => {
    const roster = {
      ...config,
      maintainers: config.maintainers.map((m) =>
        m.github === 'alem' ? { ...m, github: 'AlemTuzlak' } : m,
      ),
    }
    const snapshot = makeSnapshot({
      codeowners: 'scripts/ @TanStack/tanstack-core',
      coreReviewers: ['KevinVandy', 'tannerlinsley'],
      prs: [
        makePR({
          files: ['scripts/a.ts'],
          author: 'KevinVandy',
          assignees: ['jack'],
        }),
      ],
    })
    expect(
      planSweep(snapshot, roster).mutations.filter(
        (m) => m.kind === 'request-review',
      ),
    ).toEqual([
      { kind: 'request-review', number: 100, reviewer: 'jack' },
      { kind: 'request-review', number: 100, reviewer: 'tannerlinsley' },
    ])
  })

  it('does not request tanstack-core people when the PR is not core-owned', () => {
    const snapshot = makeSnapshot({
      codeowners: 'scripts/ @TanStack/tanstack-core',
      coreReviewers: ['tannerlinsley'],
      prs: [makePR({ files: ['README.md'], assignees: ['jack'] })],
    })
    expect(
      planSweep(snapshot, config).mutations.filter(
        (m) => m.kind === 'request-review',
      ),
    ).toEqual([{ kind: 'request-review', number: 100, reviewer: 'jack' }])
  })

  it('repairs missing requests, preserves existing assignments, and does not re-request completed reviews or self-reviews', () => {
    const snapshot = makeSnapshot({
      prs: [
        makePR({ number: 1, assignees: ['tom'] }),
        makePR({
          number: 2,
          assignees: ['alem'],
          requestedReviewers: ['ALEM'],
        }),
        makePR({
          number: 3,
          assignees: ['jack'],
          timeline: [review('JACK', hoursAgo(2), 'CHANGES_REQUESTED')],
        }),
        makePR({ number: 4, author: 'tom', assignees: ['TOM'] }),
      ],
    })
    const mutations = planSweep(snapshot, config).mutations
    expect(mutations.filter((m) => m.kind === 'assign')).toEqual([])
    expect(mutations.filter((m) => m.kind === 'request-review')).toEqual([
      { kind: 'request-review', number: 1, reviewer: 'tom' },
    ])
  })

  it('sends assignment and reviewer requests to their separate REST endpoints', async () => {
    const { client, calls } = sourceClientAnswering(() => 201)
    await executeMutations(
      client,
      'TanStack/ai',
      [
        { kind: 'assign', number: 1, assignee: 'tom' },
        { kind: 'request-review', number: 1, reviewer: 'tom' },
      ],
      noWait,
    )
    expect(calls).toEqual([
      ['POST', '/repos/TanStack/ai/issues/1/assignees', { assignees: ['tom'] }],
      ['POST', '/repos/TanStack/ai/pulls/1/reviewers', { add: ['tom'] }],
    ])
  })

  it('skips assign and review requests on a 403 and still sends the next comment', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { client, calls } = sourceClientAnswering((_method, path) =>
      path.endsWith('/comments') ? 201 : 403,
    )
    await executeMutations(
      client,
      'TanStack/ai',
      [
        { kind: 'assign', number: 1, assignee: 'tom' },
        { kind: 'request-review', number: 2, reviewer: 'ana' },
        { kind: 'comment', number: 3, body: 'hi', note: 'ack' },
      ],
      noWait,
    )
    expect(calls.at(-1)).toEqual([
      'POST',
      '/repos/TanStack/ai/issues/3/comments',
      { body: 'hi' },
    ])
    expect(warn.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringMatching(/#1 .*cannot assign or request reviews/),
      expect.stringMatching(/#2 .*cannot assign or request reviews/),
    ])
    warn.mockRestore()
  })

  it('does not post the ack when assign is forbidden, and still posts a repro and labels', async () => {
    const { client, calls } = sourceClientAnswering((_method, path) =>
      path.endsWith('/assignees') ? 403 : 201,
    )
    await executeMutations(
      client,
      'TanStack/ai',
      [
        { kind: 'assign', number: 1, assignee: 'tom' },
        {
          kind: 'comment',
          number: 1,
          body: `Thanks!\n${ACK_MARKER}`,
          note: 'ack',
        },
        {
          kind: 'comment',
          number: 1,
          body: `Repro?\n${REPRO_MARKER}`,
          note: 'repro',
        },
        { kind: 'add-labels', number: 1, labels: ['needs-repro'] },
      ],
      noWait,
    )
    expect(calls.map(([, path]) => path)).toEqual([
      '/repos/TanStack/ai/issues/1/assignees',
      '/repos/TanStack/ai/issues/1/comments',
      '/repos/TanStack/ai/issues/1/labels',
    ])
    expect(calls[1]?.[2]).toEqual({ body: `Repro?\n${REPRO_MARKER}` })
  })

  it('throws on a 403 for a comment', async () => {
    const { client } = sourceClientAnswering(() => 403)
    await expect(
      executeMutations(
        client,
        'TanStack/ai',
        [{ kind: 'comment', number: 3, body: 'hi', note: 'ack' }],
        noWait,
      ),
    ).rejects.toThrow('HTTP 403')
  })

  it('backs off 60s after a 429 and retries once', async () => {
    const statuses = [429, 201]
    const { client, calls } = sourceClientAnswering(
      () => statuses.shift() ?? 500,
    )
    const sleeps: Array<number> = []
    await executeMutations(
      client,
      'TanStack/ai',
      [{ kind: 'add-labels', number: 5, labels: ['has-pr'] }],
      { pacingMs: 0, sleepImpl: async (ms) => void sleeps.push(ms) },
    )
    expect(sleeps).toEqual([60_000])
    expect(calls).toEqual([
      ['POST', '/repos/TanStack/ai/issues/5/labels', { labels: ['has-pr'] }],
      ['POST', '/repos/TanStack/ai/issues/5/labels', { labels: ['has-pr'] }],
    ])
  })
})

describe('ensureManagedLabels', () => {
  const allButNeedsRepro = MANAGED_LABELS.filter(
    (label) => label.name !== 'needs-repro',
  ).map((label) => ({ ...label, name: label.name.toUpperCase() }))

  it('creates only the managed labels the repository does not have', async () => {
    const { client, calls } = sourceClientAnswering(() => 201, allButNeedsRepro)
    await ensureManagedLabels(client, 'TanStack/ai')
    expect(calls).toEqual([
      ['GET', '/repos/TanStack/ai/labels', undefined],
      [
        'POST',
        '/repos/TanStack/ai/labels',
        {
          name: 'needs-repro',
          color: 'e99695',
          description:
            'Needs a minimal reproduction before it can be worked on',
        },
      ],
    ])
  })

  it('throws when creating a missing label fails', async () => {
    const { client } = sourceClientAnswering(() => 422, allButNeedsRepro)
    await expect(ensureManagedLabels(client, 'TanStack/ai')).rejects.toThrow(
      'HTTP 422',
    )
  })
})

const noWait = { pacingMs: 0, sleepImpl: async () => {} }

/**
 * A real Source client over a fake network. Writes answer with the status
 * from `writeStatus`; `GET .../labels` answers `labels`.
 */
function sourceClientAnswering(
  writeStatus: (method: string, path: string) => number,
  labels: Array<unknown> = [],
) {
  const baseUrl = 'https://source.test/api/v1'
  const calls: Array<[string, string, unknown]> = []
  const client = createSourceClient({
    token: 'test-only',
    baseUrl,
    fetchImpl: async (input, init) => {
      const method = init?.method ?? 'GET'
      const path = String(input).slice(baseUrl.length)
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push([method, path, body])
      if (method === 'GET') return Response.json(labels)
      const status = writeStatus(method, path)
      return new Response(status < 300 ? '{}' : 'refused', { status })
    },
  })
  return { client, calls }
}

it('runs collection → routing → REST mutations → scorecard with paged Source data', async () => {
  const roster = {
    ...config,
    maintainers: config.maintainers.map((m) => ({
      ...m,
      github: m.github === 'alem' ? 'AlemTuzlak' : m.github,
    })),
  }
  const repo = '/repos/TanStack/ai'
  /** Epoch ms `hours` before NOW, as Source sends times. */
  const ago = (hours: number) => NOW.getTime() - hours * 3_600_000
  const page = (items: Array<unknown>, next: string | null = null) => ({
    items,
    next,
  })
  const pull = (number: number, draft: boolean) => ({
    number,
    title: `PR ${number}`,
    state: 'open',
    author: 'contributor',
    agent: null,
    labels: [],
    assignees: [],
    createdAt: ago(48),
    updatedAt: ago(24),
    closedAt: null,
    headSha: `sha${number}`,
    draft,
    buckets: { conflicts: false },
  })
  const item = (
    number: number,
    timeline: Array<unknown>,
    next: string | null = null,
  ) => ({
    htmlUrl: `https://source.test/@TanStack/ai/pull/${number}`,
    body: '',
    fixes: [],
    timeline,
    next,
  })
  // A full first timeline page: the review is only on the second page.
  const firstTimelinePage = Array.from({ length: 100 }, (_, i) => ({
    comment: `note ${i}`,
    author: 'contributor',
    agent: null,
    at: ago(47),
    review: null,
  }))
  const routes: Record<string, unknown> = {
    [`${repo}/assignees`]: [{ username: 'tom' }],
    [`${repo}/codeowners`]: {
      path: '.github/CODEOWNERS',
      rules: [
        { pattern: 'scripts/', owners: [{ name: '@TanStack/tanstack-core' }] },
      ],
    },
    [`${repo}/labels`]: MANAGED_LABELS.filter((l) => l.name !== 'has-pr'),
    [`${repo}/pulls?state=open`]: page([pull(1402, false)], 'open-2'),
    [`${repo}/pulls?state=open&cursor=open-2`]: page([pull(1403, true)]),
    [`${repo}/issues?state=open`]: page([]),
    [`${repo}/discussions?category=request&state=open`]: page([]),
    [`${repo}/discussions?category=question`]: page([]),
    [`${repo}/pulls?state=closed`]: page([]),
    [`${repo}/issues?state=closed`]: page([]),
    [`${repo}/pulls?state=closed&author=contributor`]: page([
      { ...pull(1300, false), state: 'merged' },
    ]),
    [`${repo}/issues/1402`]: item(1402, firstTimelinePage, 'timeline-2'),
    [`${repo}/issues/1402?cursor=timeline-2`]: item(1402, [
      {
        event: 'assigned',
        actor: 'github-actions[bot]',
        agent: null,
        at: ago(48),
        assignees: ['tom'],
      },
      {
        event: 'review_requested',
        actor: 'contributor',
        agent: null,
        at: ago(46),
        reviewer: 'tom',
      },
      {
        comment: 'Looks good',
        author: 'tom',
        agent: null,
        at: ago(24),
        review: 'approved',
      },
    ]),
    [`${repo}/pulls/1402`]: { reviewRequests: ['tom'], mergeable: true },
    [`${repo}/pulls/1402/files`]: {
      files: [
        { path: 'scripts/maintainer/sweep.ts', additions: 40, deletions: 2 },
      ],
    },
    [`${repo}/check-runs?sha=sha1402`]: [
      { status: 'completed', conclusion: 'success' },
    ],
    [`${repo}/issues/1403`]: item(1403, []),
    [`${repo}/pulls/1403`]: { reviewRequests: [], mergeable: true },
    [`${repo}/pulls/1403/files`]: {
      files: [{ path: 'docs/guide.md', additions: 3, deletions: 1 }],
    },
    [`${repo}/check-runs?sha=sha1403`]: [],
  }
  const baseUrl = 'https://source.test/api/v1'
  const reads: Array<string> = []
  const writes: Array<[string, string, unknown]> = []
  const client = createSourceClient({
    token: 'test-only',
    baseUrl,
    fetchImpl: async (input, init) => {
      const method = init?.method ?? 'GET'
      const path = String(input).slice(baseUrl.length)
      if (method !== 'GET') {
        writes.push([method, path, JSON.parse(String(init?.body))])
        return Response.json({})
      }
      reads.push(path)
      if (!(path in routes)) return new Response('no route', { status: 404 })
      return Response.json(routes[path])
    },
  })

  const snapshot = await collectSnapshot(client, roster, NOW)
  expect(snapshot.prs.map((pr) => pr.number)).toEqual([1402, 1403])
  expect(reads).toContain(`${repo}/pulls?state=open&cursor=open-2`)
  expect(reads).toContain(`${repo}/issues/1402?cursor=timeline-2`)
  expect(snapshot.prs[0]!.timeline).toHaveLength(103)
  expect(snapshot.prs[0]!.requestedReviewers).toEqual(['tom'])
  const plan = planSweep(snapshot, roster)
  expect(writes).toEqual([]) // collection and planning are read-only

  await ensureManagedLabels(client, roster.repo)
  await executeMutations(client, roster.repo, plan.mutations, noWait)
  expect(writes).toContainEqual([
    'POST',
    `${repo}/labels`,
    expect.objectContaining({ name: 'has-pr' }),
  ])
  expect(writes).toContainEqual([
    'POST',
    `${repo}/issues/1402/assignees`,
    { assignees: ['AlemTuzlak'] },
  ])
  expect(writes).toContainEqual([
    'POST',
    `${repo}/pulls/1402/reviewers`,
    { add: ['AlemTuzlak'] },
  ])
  expect(writes).toContainEqual([
    'POST',
    `${repo}/issues/1402/comments`,
    { body: expect.stringContaining(ACK_MARKER) },
  ])
  // The draft PR gets no writes.
  expect(writes.filter(([, path]) => path.includes('/1403'))).toEqual([])

  const card = computeScorecard(
    snapshot,
    classifyAll(snapshot, roster, NOW),
    roster,
    NOW,
    0,
  )
  expect(card.perMaintainer[0]).toMatchObject({
    reviewsCompleted7d: 1,
    medianTimeToFirstReviewHours: 24,
  })
  expect(buildScorecardEmbeds(card, roster.repo)[2]!.description).toContain(
    'median first review 24h (n=1)',
  )
})

it('does not treat assignment or review-request events as contributor replies', () => {
  const timeline = [
    comment('tom', hoursAgo(48), 'please update'),
    comment('contributor', hoursAgo(24), 'updated'),
  ]
  const before = classifyPR(makePR({ timeline }), config, NOW)
  const after = classifyPR(
    makePR({
      timeline: [
        ...timeline,
        {
          kind: 'assigned',
          actor: 'contributor',
          subject: 'jack',
          isBot: false,
          at: hoursAgo(1),
        },
        {
          kind: 'review-requested',
          actor: null,
          subject: 'tom',
          isBot: false,
          at: hoursAgo(1),
        },
      ],
    }),
    config,
    NOW,
  )
  expect(after.lastContributorActivityAt).toBe(before.lastContributorActivityAt)
  expect(after.unansweredSince).toBe(before.unansweredSince)
  expect(after.firstResponseHours).toBe(before.firstResponseHours)
})

const execFileAsync = promisify(execFile)

it('links the sweep module when node loads the file', async () => {
  const sweepHref = new URL('./sweep.ts', import.meta.url).href
  const { stdout } = await execFileAsync(process.execPath, [
    '--input-type=module',
    '--eval',
    `await import(${JSON.stringify(sweepHref)}); console.log('sweep-module-linked')`,
  ])
  expect(stdout).toContain('sweep-module-linked')
})
