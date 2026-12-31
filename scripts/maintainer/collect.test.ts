import { describe, expect, it, vi } from 'vitest'
import { collectSnapshot } from './collect.ts'
import { NOW, config } from './fixtures.ts'
import { createSourceClient } from './source.ts'

const BASE_URL = 'https://forge.test/api/v1'
const REPO = '/repos/TanStack/ai'
const HOUR_MS = 60 * 60 * 1000
const FORBIDDEN = Symbol('HTTP 403')

/** JSON bodies by request path. A path that is not here answers 404. */
type Routes = Record<string, unknown>

/** Epoch ms `hours` before NOW, as Source sends times. */
function ago(hours: number) {
  return NOW.getTime() - hours * HOUR_MS
}

function page<T>(items: Array<T>, next: string | null = null) {
  return { items, next }
}

function listItem(number: number, overrides: object = {}) {
  return {
    number,
    title: `Item ${number}`,
    state: 'open',
    author: 'contrib',
    agent: null,
    labels: [],
    assignees: [],
    createdAt: ago(48),
    updatedAt: ago(1),
    closedAt: null,
    ...overrides,
  }
}

function pullItem(number: number, overrides: object = {}) {
  return {
    ...listItem(number),
    headSha: `sha${number}`,
    draft: false,
    buckets: { conflicts: false },
    ...overrides,
  }
}

function itemDetail(
  number: number,
  timeline: Array<object>,
  overrides: object = {},
) {
  return {
    number,
    htmlUrl: `https://source.test/@TanStack/ai/pull/${number}`,
    body: 'Item body',
    fixes: [],
    timeline,
    next: null,
    ...overrides,
  }
}

function comment(author: string, hours: number, overrides: object = {}) {
  return {
    id: hours,
    comment: `Comment by ${author}`,
    author,
    agent: null,
    by: author,
    at: ago(hours),
    review: null,
    ...overrides,
  }
}

function event(name: string, actor: string, hours: number, extra = {}) {
  return {
    event: name,
    actor,
    agent: null,
    by: actor,
    at: ago(hours),
    ...extra,
  }
}

function baseRoutes(): Routes {
  return {
    [`${REPO}/assignees`]: [{ username: 'alem', displayName: 'Alem' }],
    [`${REPO}/codeowners`]: { path: '.github/CODEOWNERS', rules: [] },
    [`${REPO}/pulls?state=open`]: page([]),
    [`${REPO}/issues?state=open`]: page([]),
    [`${REPO}/discussions?category=request&state=open`]: page([]),
    [`${REPO}/discussions?category=question`]: page([]),
    [`${REPO}/pulls?state=closed`]: page([]),
    [`${REPO}/issues?state=closed`]: page([]),
    [`${REPO}/pulls?state=closed&author=contrib`]: page([
      listItem(1, { state: 'closed' }),
    ]),
  }
}

/** The four reads of one open PR, with defaults a test can replace. */
function openPullRoutes(
  pull: ReturnType<typeof pullItem>,
  parts: {
    detail?: object
    pullDetail?: object
    files?: Array<object> | null
    runs?: Array<object>
  } = {},
): Routes {
  return {
    [`${REPO}/issues/${pull.number}`]:
      parts.detail ?? itemDetail(pull.number, []),
    [`${REPO}/pulls/${pull.number}`]: parts.pullDetail ?? {
      reviewRequests: [],
      mergeable: true,
    },
    [`${REPO}/pulls/${pull.number}/files`]: {
      files: parts.files !== undefined ? parts.files : [],
    },
    [`${REPO}/check-runs?sha=${pull.headSha}`]: parts.runs ?? [],
  }
}

function withOpenPulls(
  pulls: Array<ReturnType<typeof pullItem>>,
  routes: Routes = {},
): Routes {
  return {
    ...baseRoutes(),
    ...Object.fromEntries(
      pulls.flatMap((pull) => Object.entries(openPullRoutes(pull))),
    ),
    [`${REPO}/pulls?state=open`]: page(pulls),
    ...routes,
  }
}

async function collect(routes: Routes) {
  const requested: Array<string> = []
  const fetchImpl: typeof fetch = async (input) => {
    const path = String(input).slice(BASE_URL.length)
    requested.push(path)
    if (!(path in routes)) return new Response('no route', { status: 404 })
    const body = routes[path]
    if (body === FORBIDDEN) return new Response('forbidden', { status: 403 })
    if (typeof body === 'number') return new Response('err', { status: body })
    return new Response(JSON.stringify(body), { status: 200 })
  }
  const client = createSourceClient({
    token: 't',
    baseUrl: BASE_URL,
    fetchImpl,
  })
  const snapshot = await collectSnapshot(client, config, NOW)
  return { snapshot, requested }
}

async function collectOnePull(
  pull: ReturnType<typeof pullItem>,
  parts: Parameters<typeof openPullRoutes>[1],
  routes: Routes = {},
) {
  const { snapshot } = await collect({
    ...withOpenPulls([pull]),
    ...openPullRoutes(pull, parts),
    ...routes,
  })
  return snapshot.prs[0]!
}

describe('collectSnapshot', () => {
  it('maps comments, reviews and events of a timeline', async () => {
    const pull = pullItem(10)
    const timeline = [
      comment('contrib', 10, { comment: 'Please review' }),
      event('review_requested', 'tanstack-source', 9, { reviewer: 'jack' }),
      event('assigned', 'github-actions[bot]', 8, {
        assignees: ['tom', 'alem'],
      }),
      event('labeled', 'tanstack-source', 7, { labels: ['bug'] }),
      comment('jack', 6, { comment: 'Fix it', review: 'changes_requested' }),
      event('head_updated', 'tanstack-source', 4),
      comment('helper', 2, { comment: 'Agent note', agent: 'claude-code' }),
    ]

    const pr = await collectOnePull(pull, {
      detail: itemDetail(10, timeline),
    })

    expect(pr.timeline).toEqual([
      {
        kind: 'comment',
        actor: 'contrib',
        isBot: false,
        at: '2026-07-15T14:00:00.000Z',
        body: 'Please review',
      },
      {
        kind: 'review-requested',
        actor: 'tanstack-source',
        isBot: true,
        at: '2026-07-15T15:00:00.000Z',
        subject: 'jack',
      },
      {
        kind: 'assigned',
        actor: 'github-actions[bot]',
        isBot: true,
        at: '2026-07-15T16:00:00.000Z',
        subject: 'tom',
      },
      {
        kind: 'assigned',
        actor: 'github-actions[bot]',
        isBot: true,
        at: '2026-07-15T16:00:00.000Z',
        subject: 'alem',
      },
      {
        kind: 'review',
        actor: 'jack',
        isBot: false,
        at: '2026-07-15T18:00:00.000Z',
        reviewState: 'CHANGES_REQUESTED',
      },
      {
        kind: 'commit',
        actor: 'contrib',
        isBot: false,
        at: '2026-07-15T20:00:00.000Z',
      },
      {
        kind: 'comment',
        actor: 'helper',
        isBot: true,
        at: '2026-07-15T22:00:00.000Z',
        body: 'Agent note',
      },
    ])
  })

  it('skips line comments and keeps conversation comments', async () => {
    const pull = pullItem(10)
    const timeline = [
      comment('jack', 6, {
        comment: 'Rename this',
        path: 'src/a.ts',
        reviewId: 5,
      }),
      comment('contrib', 3, { comment: 'Done, please look again' }),
    ]

    const pr = await collectOnePull(pull, {
      detail: itemDetail(10, timeline),
    })

    expect(pr.timeline).toEqual([
      {
        kind: 'comment',
        actor: 'contrib',
        isBot: false,
        at: '2026-07-15T21:00:00.000Z',
        body: 'Done, please look again',
      },
    ])
  })

  it('pages a timeline past its first 100 entries', async () => {
    const pull = pullItem(10)
    const firstHundred = Array.from({ length: 100 }, (_, i) =>
      comment('contrib', 200 - i),
    )

    const pr = await collectOnePull(
      pull,
      { detail: itemDetail(10, firstHundred, { next: 'c2' }) },
      {
        [`${REPO}/issues/10?cursor=c2`]: itemDetail(10, [
          comment('jack', 1, { comment: 'Entry 101' }),
        ]),
      },
    )

    expect(pr.timeline).toHaveLength(101)
    expect(pr.timeline[100]).toMatchObject({ actor: 'jack', body: 'Entry 101' })
  })

  it('derives the PR fields from the item, detail, files and check runs', async () => {
    const pull = pullItem(10, {
      labels: ['bug'],
      assignees: ['tom'],
      buckets: { conflicts: true },
    })

    const pr = await collectOnePull(pull, {
      detail: itemDetail(10, [], {
        fixes: [{ number: 50, title: 'Bug', state: 'open', staged: false }],
      }),
      pullDetail: { reviewRequests: ['jack'], mergeable: null },
      files: [
        { path: 'packages/ai/src/a.ts', additions: 10, deletions: 2 },
        { path: 'docs/x.md', additions: 3, deletions: 0 },
      ],
      runs: [
        { name: 'test', status: 'completed', conclusion: 'success' },
        { name: 'e2e', status: 'completed', conclusion: 'failure' },
      ],
    })

    expect(pr).toMatchObject({
      number: 10,
      url: 'https://source.test/@TanStack/ai/pull/10',
      author: 'contrib',
      authorIsBot: false,
      authorAccountCreatedAt: null,
      authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
      createdAt: '2026-07-14T00:00:00.000Z',
      updatedAt: '2026-07-15T23:00:00.000Z',
      isDraft: false,
      mergeable: 'CONFLICTING',
      reviewDecision: '',
      additions: 13,
      deletions: 2,
      changedFiles: 2,
      files: ['packages/ai/src/a.ts', 'docs/x.md'],
      labels: ['bug'],
      assignees: ['tom'],
      requestedReviewers: ['jack'],
      ciState: 'failure',
      linkedIssues: [50],
    })
  })

  it('does not treat a missing diff as an empty one', async () => {
    const pr = await collectOnePull(pullItem(10), { files: null })

    expect(pr.additions).toBeNull()
    expect(pr.deletions).toBeNull()
  })

  it.each(['truncated', 'tooLarge'] as const)(
    'keeps returned paths when the diff is %s and leaves line totals null',
    async (flag) => {
      const pull = pullItem(10)
      const pr = await collectOnePull(
        pull,
        {},
        {
          [`${REPO}/pulls/10/files`]: {
            files: [{ path: 'src/a.ts', additions: 2, deletions: 1 }],
            [flag]: true,
          },
        },
      )

      expect(pr.files).toEqual(['src/a.ts'])
      expect(pr.additions).toBeNull()
      expect(pr.deletions).toBeNull()
    },
  )

  it.each([
    {
      name: 'a later approval replaces the same reviewer’s change request',
      reviews: [
        comment('jack', 6, { review: 'changes_requested' }),
        comment('jack', 3, { review: 'approved' }),
      ],
      expected: 'APPROVED',
    },
    {
      name: 'one open change request wins over another approval',
      reviews: [
        comment('jack', 6, { review: 'approved' }),
        comment('tom', 3, { review: 'changes_requested' }),
      ],
      expected: 'CHANGES_REQUESTED',
    },
    {
      name: 'comment-only and bot reviews do not decide',
      reviews: [
        comment('jack', 6, { review: 'commented' }),
        comment('tanstack-source', 3, { review: 'approved' }),
      ],
      expected: '',
    },
  ])('reviewDecision: $name', async ({ reviews, expected }) => {
    const pr = await collectOnePull(pullItem(10), {
      detail: itemDetail(10, reviews),
    })
    expect(pr.reviewDecision).toBe(expected)
  })

  it.each([
    { summary: true, conflicts: true, expected: 'MERGEABLE' },
    { summary: false, conflicts: false, expected: 'CONFLICTING' },
    { summary: null, conflicts: false, expected: 'MERGEABLE' },
    { summary: null, conflicts: null, expected: 'UNKNOWN' },
  ])(
    'mergeable is $expected for summary $summary and bucket conflicts $conflicts',
    async ({ summary, conflicts, expected }) => {
      const pr = await collectOnePull(
        pullItem(10, { buckets: { conflicts } }),
        {
          pullDetail: { reviewRequests: [], mergeable: summary },
        },
      )
      expect(pr.mergeable).toBe(expected)
    },
  )

  it.each([
    { name: 'no check runs', runs: [], expected: 'unknown' },
    {
      name: 'a queued run',
      runs: [
        { status: 'completed', conclusion: 'success' },
        { status: 'queued', conclusion: null },
      ],
      expected: 'pending',
    },
    {
      name: 'a failure while another run is queued',
      runs: [
        { status: 'completed', conclusion: 'timed_out' },
        { status: 'queued', conclusion: null },
      ],
      expected: 'failure',
    },
    {
      name: 'a failure that a re-run superseded',
      runs: [
        { status: 'completed', conclusion: 'failure', superseded: true },
        { status: 'completed', conclusion: 'success' },
        { status: 'completed', conclusion: 'skipped' },
      ],
      expected: 'success',
    },
  ])('ciState with $name is $expected', async ({ runs, expected }) => {
    const pr = await collectOnePull(pullItem(10), { runs })
    expect(pr.ciState).toBe(expected)
  })

  it('reads the merged-PR history once per author', async () => {
    const pulls = [
      pullItem(10),
      pullItem(11),
      pullItem(12, { author: 'alem' }),
      pullItem(13, { author: 'helper', agent: 'claude-code' }),
    ]

    const { snapshot, requested } = await collect(
      withOpenPulls(pulls, {
        [`${REPO}/pulls?state=closed&author=contrib`]: page([
          listItem(2, { state: 'closed' }),
          listItem(1, { state: 'merged' }),
        ]),
      }),
    )

    expect(
      snapshot.prs.map((pr) => [pr.authorAssociation, pr.authorIsBot]),
    ).toEqual([
      ['CONTRIBUTOR', false],
      ['CONTRIBUTOR', false],
      ['MEMBER', false],
      ['NONE', true],
    ])
    expect(
      requested.filter((path) => path.includes('state=closed&author=')),
    ).toEqual([`${REPO}/pulls?state=closed&author=contrib`])
  })

  it('goes on without members when the assignee list is forbidden', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const pr = await collectOnePull(
      pullItem(10, { author: 'alem' }),
      {},
      {
        [`${REPO}/assignees`]: FORBIDDEN,
        [`${REPO}/pulls?state=closed&author=alem`]: page([
          listItem(1, { state: 'merged' }),
        ]),
      },
    )

    expect(pr.authorAssociation).toBe('CONTRIBUTOR')
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it('does not mark a first-time author when membership is unknown', async () => {
    const pr = await collectOnePull(
      pullItem(10, { author: 'newcomer' }),
      {},
      {
        [`${REPO}/assignees`]: FORBIDDEN,
        [`${REPO}/pulls?state=closed&author=newcomer`]: page([
          listItem(1, { state: 'closed' }),
        ]),
      },
    )

    expect(pr.authorAssociation).toBe('NONE')
  })

  it('leaves CI unknown when the check runs are forbidden', async () => {
    const pull = pullItem(10)

    const pr = await collectOnePull(
      pull,
      {},
      { [`${REPO}/check-runs?sha=${pull.headSha}`]: FORBIDDEN },
    )

    expect(pr.ciState).toBe('unknown')
  })

  it('throws when the assignee list fails for a reason other than 403', async () => {
    await expect(
      collect({
        ...baseRoutes(),
        [`${REPO}/assignees`]: 500,
      }),
    ).rejects.toThrow('HTTP 500')
  })

  it('maps open issues with their body and timeline', async () => {
    const { snapshot } = await collect({
      ...baseRoutes(),
      [`${REPO}/issues?state=open`]: page([
        listItem(20, { author: 'renovate', labels: ['bug'] }),
      ]),
      [`${REPO}/issues/20`]: itemDetail(20, [comment('jack', 5)], {
        htmlUrl: 'https://source.test/@TanStack/ai/issues/20',
        body: 'It breaks',
      }),
    })

    expect(snapshot.issues).toEqual([
      {
        type: 'issue',
        number: 20,
        title: 'Item 20',
        url: 'https://source.test/@TanStack/ai/issues/20',
        author: 'renovate',
        authorIsBot: true,
        authorAssociation: 'NONE',
        createdAt: '2026-07-14T00:00:00.000Z',
        updatedAt: '2026-07-15T23:00:00.000Z',
        body: 'It breaks',
        labels: ['bug'],
        assignees: [],
        timeline: [
          {
            kind: 'comment',
            actor: 'jack',
            isBot: false,
            at: '2026-07-15T19:00:00.000Z',
            body: 'Comment by jack',
          },
        ],
      },
    ])
  })

  it('writes the code owner rules as CODEOWNERS lines', async () => {
    const { snapshot } = await collect({
      ...baseRoutes(),
      [`${REPO}/codeowners`]: {
        path: '.github/CODEOWNERS',
        rules: [
          {
            line: 1,
            pattern: 'scripts/',
            owners: [
              {
                name: '@TanStack/tanstack-core',
                kind: 'team',
                people: [
                  { username: 'KevinVandy', active: true },
                  { username: '@tannerlinsley', active: true },
                  { username: 'AlemTuzlak', active: true },
                  { username: 'KevinVandy', active: true },
                  { username: 'former', active: false },
                ],
              },
            ],
          },
          { line: 2, pattern: 'scripts/*.models.json', owners: [] },
        ],
      },
    })

    expect(snapshot.codeowners).toBe(
      'scripts/ @TanStack/tanstack-core\nscripts/*.models.json',
    )
    expect(snapshot.coreReviewers).toEqual([
      'KevinVandy',
      'tannerlinsley',
      'AlemTuzlak',
    ])
  })

  it('throws when the default branch has no CODEOWNERS', async () => {
    await expect(
      collect({
        ...baseRoutes(),
        [`${REPO}/codeowners`]: { path: null, rules: [] },
      }),
    ).rejects.toThrow('Default-branch CODEOWNERS is missing')
  })

  it('gives no discussions when Community is empty', async () => {
    const { snapshot } = await collect(baseRoutes())
    expect(snapshot.discussions).toEqual([])
  })

  it('maps discussions and pages the replies of a question', async () => {
    const discussion = {
      title: 'How do I stream?',
      author: 'asker',
      voteCount: 4,
      locked: false,
      state: 'open',
      createdAt: ago(30),
      updatedAt: ago(2),
    }
    const { snapshot } = await collect({
      ...baseRoutes(),
      [`${REPO}/discussions?category=request&state=open`]: page([
        {
          ...discussion,
          number: 2,
          category: 'request',
          replyCount: 0,
          acceptedReplyId: null,
          htmlUrl: 'https://source.test/d/2',
        },
      ]),
      [`${REPO}/discussions?category=question`]: page([
        {
          ...discussion,
          number: 3,
          category: 'question',
          replyCount: 2,
          acceptedReplyId: 41,
          htmlUrl: 'https://source.test/d/3',
        },
      ]),
      [`${REPO}/discussions/3`]: {
        body: 'Question',
        replies: [{ id: 40, author: 'alem', createdAt: ago(20) }],
        next: 40,
      },
      [`${REPO}/discussions/3?after=40`]: {
        body: 'Question',
        replies: [{ id: 41, author: 'renovate', createdAt: ago(10) }],
        next: null,
      },
    })

    expect(snapshot.discussions).toEqual([
      {
        type: 'discussion',
        number: 2,
        title: 'How do I stream?',
        url: 'https://source.test/d/2',
        author: 'asker',
        createdAt: '2026-07-14T18:00:00.000Z',
        updatedAt: '2026-07-15T22:00:00.000Z',
        isAnswered: false,
        category: 'request',
        upvotes: 4,
        commentCount: 0,
        comments: [],
      },
      {
        type: 'discussion',
        number: 3,
        title: 'How do I stream?',
        url: 'https://source.test/d/3',
        author: 'asker',
        createdAt: '2026-07-14T18:00:00.000Z',
        updatedAt: '2026-07-15T22:00:00.000Z',
        isAnswered: true,
        category: 'question',
        upvotes: 4,
        commentCount: 2,
        comments: [
          { actor: 'alem', isBot: false, at: '2026-07-15T04:00:00.000Z' },
          { actor: 'renovate', isBot: true, at: '2026-07-15T14:00:00.000Z' },
        ],
      },
    ])
  })

  it('collects items closed in the lookback, with files of merged PRs only', async () => {
    const createdBeforeScan = listItem(5, {
      state: 'closed',
      createdAt: ago(24 * 400),
      closedAt: ago(24),
    })
    const { snapshot, requested } = await collect({
      ...baseRoutes(),
      [`${REPO}/pulls?state=closed`]: page(
        [
          listItem(32, {
            state: 'merged',
            createdAt: ago(24 * 20),
            closedAt: ago(24),
          }),
          listItem(31, { state: 'closed', closedAt: ago(5) }),
          listItem(30, { state: 'merged', closedAt: ago(24 * 15) }),
          createdBeforeScan,
        ],
        'c2',
      ),
      [`${REPO}/issues/32`]: itemDetail(32, [
        event('merged', 'jack', 25),
        comment('jack', 26, { review: 'approved' }),
      ]),
      [`${REPO}/pulls/32/files`]: {
        files: [{ path: 'packages/ai/x.ts', additions: 1, deletions: 1 }],
      },
      [`${REPO}/issues/31`]: itemDetail(31, []),
      [`${REPO}/issues?state=closed`]: page([
        listItem(33, { state: 'closed', closedAt: ago(3) }),
      ]),
      [`${REPO}/issues/33`]: itemDetail(33, [], {
        htmlUrl: 'https://source.test/@TanStack/ai/issues/33',
      }),
    })

    expect(snapshot.recentlyClosed).toEqual([
      {
        type: 'pr',
        number: 32,
        title: 'Item 32',
        url: 'https://source.test/@TanStack/ai/pull/32',
        author: 'contrib',
        authorIsBot: false,
        createdAt: '2026-06-26T00:00:00.000Z',
        closedAt: '2026-07-15T00:00:00.000Z',
        mergedAt: '2026-07-14T23:00:00.000Z',
        files: ['packages/ai/x.ts'],
        timeline: [
          {
            kind: 'review',
            actor: 'jack',
            isBot: false,
            at: '2026-07-14T22:00:00.000Z',
            reviewState: 'APPROVED',
          },
        ],
      },
      {
        type: 'pr',
        number: 31,
        title: 'Item 31',
        url: 'https://source.test/@TanStack/ai/pull/31',
        author: 'contrib',
        authorIsBot: false,
        createdAt: '2026-07-14T00:00:00.000Z',
        closedAt: '2026-07-15T19:00:00.000Z',
        mergedAt: null,
        files: [],
        timeline: [],
      },
      {
        type: 'issue',
        number: 33,
        title: 'Item 33',
        url: 'https://source.test/@TanStack/ai/issues/33',
        author: 'contrib',
        authorIsBot: false,
        createdAt: '2026-07-14T00:00:00.000Z',
        closedAt: '2026-07-15T21:00:00.000Z',
        mergedAt: null,
        files: [],
        timeline: [],
      },
    ])
    expect(requested).not.toContain(`${REPO}/pulls?state=closed&cursor=c2`)
  })
})
