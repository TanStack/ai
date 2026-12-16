# Maintainer toolset

Automation that keeps on top of open PRs, issues, and discussions on TanStack
Source. Discussions are Source Community posts (feature requests and questions).

- **Sweep** (`.source/workflows/maintainer-sweep.ts`, every 3h): assigns each
  eligible open PR/issue to a maintainer (drafts and suspected drive-by PRs
  and bot items are skipped), requests the assigned PR maintainer’s review,
  posts a one-time ack comment with a deterministic pre-review checklist, asks
  for a reproduction on bug reports that lack one, and reconciles
  `waiting-on: *` / `ready-to-merge` / `merge-conflicts` / `needs-repro` /
  `has-pr` labels.
- **Scorecard** (`.source/workflows/maintainer-scorecard.ts`, daily at 21:00
  UTC): prints a to-do digest to the job log. The digest shows SLA breaches,
  ready-to-merge PRs, per-maintainer queues (including which items got fresh
  contributor replies), new/flagged/stale items, unanswered discussions,
  response-time stats, and review velocity.

Both are **stateless and API-only**. They call only the Source REST API.

- **Metrics:** each run recomputes every metric (first-response time, 7-day
  deltas, SLA clocks) from Source timelines.
- **Idempotency:** HTML markers in bot comments, plus the visible assignment
  and label state.
- **PR code:** the jobs never check out or run it.

## Configuration — `.github/maintainers.json`

| Field                              | Meaning                                                                                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `maintainers[].github`             | GitHub login; the roster defines who counts as "a maintainer responded".                                                                                                                                                             |
| `maintainers[].discord`            | Discord user id (snowflake) for digest @-mentions; `null` → plain bold name.                                                                                                                                                         |
| `maintainers[].areas`              | Optional file globs (`**`, `*`, `?`) giving this maintainer routing priority for matching PRs (issues match package names in title/body). Among equally loaded maintainers, merged-PR history also supplies file/package experience. |
| `maintainers[].maxOpenAssignments` | Legacy field, ignored by routing. Open-assignment counts never block assignment.                                                                                                                                                     |
| `sla.firstResponseHours`           | Deadline for the first human response on a new item (default 24h).                                                                                                                                                                   |
| `sla.followUpResponseHours`        | Deadline for answering a follow-up message (default 48h).                                                                                                                                                                            |
| `sla.staleAuthorDays`              | Author silence before an item is a nudge/close candidate (default 14d).                                                                                                                                                              |
| `spam.*`                           | Drive-by/bounty heuristic: account younger than `maxAccountAgeDays` **and** diff ≤ `maxChangedLines` **and** no linked issue → flagged for human judgment, never auto-acked.                                                         |
| `botAllowlist`                     | Logins always treated as bots (excluded from human metrics and acks).                                                                                                                                                                |
| `maxCommentsPerRun`                | Safety cap on comments per sweep; overflow defers to the next run.                                                                                                                                                                   |

## Assignment order

1. If an unassigned PR closes an open issue that already has an assignee, and
   that assignee is on the roster and did not author the PR, assign the PR to
   them. This wins over the core-review rule. The first linked issue with a
   qualifying assignee wins. A missing issue, a non-roster assignee, or an
   assignee who authored the PR falls through to the steps below.
2. Route unassigned core-owned PRs first. Read the CODEOWNERS rules of the
   default branch from Source `/codeowners`, including last-match and ownerless
   exceptions.
   Assign these PRs to the core reviewer (`AlemTuzlak`, `jherr` or `tombeckenham`) with
   the fewest assigned PRs. A core reviewer never gets their own PR. If no core
   reviewer is free, choose another maintainer with the fewest assigned PRs.
3. Route other unassigned PRs to the least-loaded maintainer who is not the
   author. Break load ties with configured areas and matching files or packages
   from PRs merged in the last 14 days (authored or reviewed by the maintainer).
   Remaining ties use a deterministic rotation based on the item number.
4. Route unassigned issues with a separate issue count. Package names in the
   title/body break load ties using configured areas.

Every eligible item gets an assignee when the roster has someone other than
its author. The old assignment caps no longer apply. Existing assignments stay
in place. Core approval and author exclusions can prevent a perfectly even
split; later assignments fill the smaller queues first.

The sweep requests reviews from PR assignees unless they authored the PR,
already have a pending request, or have submitted a review. A core-owned PR
also requests each person listed on `@TanStack/tanstack-core` in `/codeowners`.
This also repairs a run that assigned a PR but failed before requesting review.
It does not keep re-requesting completed reviews. Dry-run output includes
review requests. A forbidden assign does not post the ack that would name that
assignee.

## Review velocity

Each maintainer's digest queue includes:

- **Reviews/7d:** submitted reviews in the last seven days across open PRs and
  PRs closed in the 14-day lookback. Repeat reviews count as separate completed
  reviews; comments, pending reviews, bots, and self-reviews do not count.
- **Median first review:** hours from the earliest assignment or review request
  to that maintainer's first submitted review on a PR. The first review must
  fall in the last seven days. Repeated requests do not reset the clock.
- **Sample count:** PRs with both timestamps. Reviews without a preceding
  assignment/request count toward throughput, but have no latency sample.

PR files, review requests, and review timelines are paginated, so a core-owned
path or first review beyond the first page is included. Assignment/request
activity does not count as a conversation reply or reset SLA clocks.

## What the jobs need on Source

- **Token:** each job uses its run token (`TSS_TOKEN`). You do not add a
  secret.
- **Sweep permissions:** `issues: 'triage'` (labels, assignees, review
  requests) and `comment: 'any'` (comments on issues and PRs), set in
  `maintainer-sweep.ts`. Both work only in a protected run. The `main` branch
  rule requires a PR, so the scheduled run on `main` is protected.
- **Scorecard:** read only. A Discord webhook URL cannot be a Source CI secret,
  so the CI digest stays in the job log.

The sweep writes as the TanStack Source bot. If a token cannot assign people or
request reviews (HTTP 403), the sweep skips that write with a warning and goes
on.

**Dry run in CI:** start a manual run of `maintainer-sweep`. Its `dry_run`
input is on by default. A scheduled run always writes.

## Running locally

```bash
# Log in once. The scripts use the token of this login.
src auth login

# Dry-run: prints the mutation plan / digest, changes nothing
pnpm maintainer:sweep --dry-run
pnpm maintainer:scorecard --dry-run

# Tests
pnpm test:maintainer
```

Both entries use the first token that they find:

1. `SOURCE_MAINTAINER_TOKEN`
2. `TSS_TOKEN` (set in every Source CI job)
3. `src auth token` (your `src` login)

Two more variables change the target:

- `TSS_FORGE_URL`: the API base URL. The default is
  `https://source.tanstack.com/api/v1`.
- `TSS_REPO`: the repo. The default is `repo` in `.github/maintainers.json`.

To post the digest to Discord, set `DISCORD_WEBHOOK_URL` and run
`pnpm maintainer:scorecard` without `--dry-run`.

## Layout

Only the I/O files call Source. To change the routing or SLA rules, edit the
pure files.

- **Reads:** `source.ts` (REST client and cursor pager) and `collect.ts` (open
  and closed items, timelines, PR detail, files, check runs, `/codeowners`,
  `/assignees`, Community discussions).
- **Writes:** `actions.ts` (assignees, review requests, comments, labels).
- **Posts:** `discord.ts` renders the digest and posts it to Discord.
- **Pure logic:** `classify.ts` (waiting-on state machine and SLA clocks),
  `route.ts` (assignment), `metrics.ts` (scorecard), `comments.ts`, `glob.ts`,
  `config.ts`. These files make no API calls, so tests run them on fixtures.
- **Entry points:** `sweep.ts` and `scorecard.ts`. `env.ts` finds the token
  and the forge URL.
