# Contributing to TanStack AI

Thanks for contributing! This guide covers everything you need to get from a fresh clone to a merged PR.

## Before you start

- Search the [open and closed issues](https://github.com/TanStack/ai/issues?q=is%3Aissue) and [open and closed pull requests](https://github.com/TanStack/ai/pulls?q=is%3Apr) before starting work to avoid duplicating an existing report or contribution.
- Keep each pull request focused on one change or topic. Pull requests that combine unrelated changes will be closed with a request to split them into separately reviewable contributions.
- Every pull request must follow the [TanStack AI pull request template](.github/pull_request_template.md). Write a concise description that clearly explains what changed and why, and complete the template without removing or bypassing its required sections.
- You may use AI tools to help generate code, but you remain responsible for understanding, testing, and verifying every submitted change. Do not submit unreviewed, low-quality, or irrelevant generated code.
- Do not mass-submit unrelated or low-quality AI-generated pull requests. We treat that behavior as spam and may close the pull requests, block the contributor, and report the GitHub account.

## Prerequisites

- **pnpm**: 11.29.1 or newer. Use the version pinned in `packageManager` (`pnpm@11.29.1`).
  - Recommended: install via [Corepack](https://nodejs.org/api/corepack.html). Run `corepack enable` once and pnpm is managed automatically.
- **Node**: the Node 24 version in `.nvmrc`. On Node 22, Nx fails to load the workspace plugin.
- **Git**.

## Initial setup

```bash
git clone https://github.com/TanStack/ai.git
cd ai
pnpm install
pnpm run build:all   # build all public packages once so workspace deps resolve
```

`pnpm install` runs Playwright's chromium download (used by the E2E suite). If you don't need E2E, you can skip it via `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 pnpm install`.

## Repository layout

```
packages/    # Public, published packages (@tanstack/ai, @tanstack/ai-openai, etc.)
testing/                # Internal test harnesses — NOT published
  e2e/                  # Playwright + aimock E2E suite (mandatory coverage for all changes)
  panel/                # Stream processor visualisation panel
examples/               # Example apps (React, Solid, Vue, Svelte, vanilla)
codemods/               # Internal codemods (not published)
docs/                   # Documentation source
scripts/                # Repo-level scripts (doc generation, model sync, link verification, maintainer sweep)
agent-scripts/          # Repo GitHub agents (PR review bot)
```

- Direct children of `packages/` are public packages (published to npm).
- Everything under `examples/`, `testing/`, and `codemods/` is `"private": true` and excluded from build/publish.
- The build system is **Nx** with affected-target detection.
- The package manager is **pnpm** with workspace + catalog protocols.

For deeper architecture details (adapter system, isomorphic tools, framework integrations), see `CLAUDE.md` at the repo root.

## Syncing model metadata

`pnpm generate:models` is the maintainer command behind the daily `sync-models` workflow on TanStack Source (`.source/workflows/sync-models.ts`, branch `automated/sync-models`). It:

1. Fetches the OpenRouter, Vercel AI Gateway, LLM Gateway, and Neon AI Gateway catalogs.
2. Regenerates `src/model-meta.ts` in each of the four adapter packages.
3. Inserts **new** native-provider models from [modelschemas](https://modelschemas.com) (`@modelschemas/client`) into `ai-openai`, `ai-anthropic`, `ai-gemini`, `ai-grok`, `ai-groq`, `ai-mistral`, and `ai-byteplus`. Ids, activity, limits, modalities, capabilities, and server tools come from each provider's own catalog, with no second source. A field the catalog leaves `null` is unknown and writes nothing. The sync skips a row that is not a chat model, or that does not state its input modalities and text output (the log counts each reason). Model metadata has no prices: they change faster than a release, so apps read them live (`docs/advanced/model-prices.md`).
4. Inserts **new** ElevenLabs text-to-speech, music, sound-effect, and voice-design ids from [modelschemas](https://modelschemas.com/v1/schemas/elevenlabs) into `packages/ai-elevenlabs/src/model-meta.ts` (`scripts/sync-elevenlabs-models.ts`, also through `@modelschemas/client`). Text-to-speech ids are catalog rows with `providerMetadata.canDoTextToSpeech`. Music, sound-effect, and voice-design ids are the `model_id` enums of their request schemas. Transcription ids stay hand-maintained.
5. Writes a patch changeset for the packages that changed.

The sync builds every file before it writes one, so a run that stops leaves no partial change. It stops with an error when modelschemas is down, when a catalog is empty, when one row does not have a field the sync reads in the shape it reads it (a missing `rawId`, a renamed `modalities`, a capability flag that is not a boolean), or when an array or type map it must update is missing from a `model-meta.ts`.

Reads against modelschemas work without a key (60 req/h per IP). For the higher limit, an admin sets the `MODELSCHEMAS_API_KEY` CI secret: `src secret set MODELSCHEMAS_API_KEY --env development --host modelschemas.com --header Authorization < key.txt`.

Rules the generator follows:

- Keep OpenRouter routing aliases (ids that start with `~`) in the OpenRouter catalog. Users can pass `chat({ model: '~anthropic/claude-haiku-latest' })`. The generated constant name maps `~` to `_`.
- Do **not** copy those aliases into native provider files (any of the seven packages above). Those adapters only accept the provider's own ids.
- For a new native-provider model, write id, limits, and modalities. Infer features from the catalog capabilities: a map of flags where only `true` counts (an absent key is unknown). A model reasons when its row has a `reasoning` object or a `reasoning` flag. `reasoning_effort` and `include_reasoning` do not count: they say that the endpoint accepts the parameter, for every model on it. Write `supports.tools` from the row's `serverTools`, kept to the tool kinds the adapter implements. `serverTools: null` is unknown and writes `[]`. Do **not** copy another model's tool list (`computer_use`, `google_search`, `x_search`, and similar). The sync does not write a model's `reasoning` levels yet: add those by hand, with the entry in the provider's `*_REASONING` map. BytePlus inserts never claim `structured_outputs`: that gate is a live-probed list.
- ElevenLabs music and voice-design ids are pinned to SDK unions. An id the ElevenLabs SDK does not know yet fails the type-check, so wait for the SDK. BytePlus video and image duration/size tables stay hand-curated.
- Anthropic first-party ids use dashes (`claude-fable-5-1`). OpenRouter uses dots (`claude-fable-5.1`). The generator takes the modelschemas native id (already hyphenated) and does not copy the dotted OpenRouter slug into `ai-anthropic`. Dated Anthropic snapshots (`claude-haiku-4-5-20251001`) are skipped; the undated alias is the public id.
- Write a row in the provider's `*ChatModelToolCapabilitiesByName` map for every new chat model, even when `supports.tools` is still `[]`. Missing that row makes `ResolveToolCapabilities` fall back to `readonly []`.
- For new Anthropic models, infer the provider-options mix from the catalog: a sampling flag that is `true` → `AnthropicSamplingOptions`; none → `AnthropicMaxTokensOptions`. Thinking is not in the mix: `chat({ reasoning })` sets it. Every new Claude model gets `AnthropicCacheControlOptions`.
- The age check reads `firstSeenAt`: the release date when the provider states one, and otherwise the day modelschemas first saw the id. A model released more than 30 days before the last sync is not added. To add an older model, write it by hand, or use a one-off older cutoff in `scripts/.sync-models-last-run`.
- Leave curated tools and flags on existing models alone. Edit those by hand after the sync PR opens.

Do not rebase or hand-edit `automated/sync-models`. The next scheduled run force-pushes that branch from `main`. Merge generator fixes to `main` first, then let the workflow rebuild the sync PR.

The workflow opens the sync PR on TanStack Source only, and `main` merges on GitHub. A maintainer clicks **Open on GitHub** on that PR (or runs `src github-sync open <number>`) once. After that, each daily force-push goes on to the GitHub PR, and its checks run there.

## Syncing provider clients

The provider HTTP clients are generated. [Kubb](https://kubb.dev) reads the OpenAPI document that [modelschemas](https://modelschemas.com) publishes for each provider (`GET /v1/openapi/{provider}`). Do not edit the generated files by hand.

| Goal                                     | Command                                |
| ---------------------------------------- | -------------------------------------- |
| Regenerate the clients                   | `pnpm generate:provider-clients`       |
| Fail when a live document changes output | `pnpm generate:provider-clients:check` |

- `scripts/provider-clients/providers.ts` lists the providers and the package of each one. A package that speaks another provider's API (Groq, Grok, Azure, and the gateways use the OpenAI API) uses that provider's client. It does not get its own copy.
- Each client is written to `src/generated/client/` in its package (`sdk.ts` and `types.ts`). All clients share one runtime from `@tanstack/ai-utils/kubb`.
- A provider is skipped when modelschemas has no document for it (`missing_connect`, `no_endpoints`, `unknown_provider`). Its committed client does not change.
- The generated functions build the path and the body. The hand-written code in each package's `src/client/` still does auth, retries, errors, SSE parsing, and audio bytes. It also sends the calls that the documents do not describe, such as file uploads and job status.

The daily **Sync Provider Clients** workflow runs the check. When a document changed, it regenerates the clients and opens a PR from `automated/sync-provider-clients`. Review the diff, then update the adapters if an operation that they call changed.

## Day-to-day commands

All commands are run from the repo root. Nx handles affected detection and caching.

| Goal                          | Command             |
| ----------------------------- | ------------------- |
| Run unit tests (affected)     | `pnpm test:lib`     |
| Watch unit tests              | `pnpm test:lib:dev` |
| Type-check (affected)         | `pnpm test:types`   |
| Lint (affected)               | `pnpm test:oxlint`  |
| Verify build artifacts        | `pnpm test:build`   |
| Format the repo               | `pnpm format`       |
| Build (affected)              | `pnpm build`        |
| Build everything              | `pnpm build:all`    |
| Run the full CI suite locally | `pnpm test`         |
| Run the affected-PR check     | `pnpm test:pr`      |
| E2E suite                     | `pnpm test:e2e`     |
| E2E with Playwright UI        | `pnpm test:e2e:ui`  |

On TanStack Source, the `autofix` check runs `pnpm format` on your PR and adds the result as a fixup. On a PR from GitHub, the fixup stays a suggestion until someone runs `src ci fixup apply <id>`.

Working on a single package? `cd packages/<pkg>` and use its scripts directly (`pnpm test:lib`, `pnpm test:types`, etc.).

### Faster local runs

Root `pnpm test`, `pnpm test:pr`, and `pnpm test:lib` set `VITEST_MAX_WORKERS=1`. Nx runs 4 tasks at a time (`nx.json` `parallel`). Together that stops each package from spawning one Vitest worker per CPU core while 15 packages already run in parallel.

A single package still uses all cores:

```bash
cd packages/ai
pnpm test:lib
```

Local `pnpm test:e2e` runs openai, anthropic, and gemini. If none of those providers support a feature, the feature still runs on the providers that do. An explicit `E2E_PROVIDERS` list runs only those providers. CI always runs the full matrix.

```bash
E2E_PROVIDERS=* pnpm test:e2e          # full matrix locally
E2E_PROVIDERS=grok pnpm test:e2e       # one provider
```

Playwright does not retry or record video locally. CI retries twice and keeps the video of a failed test.

## Coverage

**Coverage runs in CI only. It is not part of `pnpm test`, `pnpm test:pr`, or any git hook, and you are not expected to run it locally.**

The `Coverage` job on every PR measures each affected package that has a `test:coverage` target twice: once on your branch and once on its merge-base with `main`. The job fails only when a metric (statements, branches, functions, lines) is at or above 60% on the merge-base and under 60% on your branch. Other drops are listed, but they do not fail the job. A package that is already under 60% on `main` cannot fail it. Packages your PR didn't affect, and packages without that target, are never measured.

There is no baseline file to keep in sync, and nothing to update when a package is added or removed: both numbers come from the same job on the same runner.

Read the numbers in the PR comment that the `Coverage` job posts. It shows a per-package table with deltas, and the job updates the same comment on each push. A PR from a fork gets no comment, because its token cannot write one. The same table is in the job summary: open the `Coverage` job from the PR's Checks tab.

On TanStack Source, the same check runs as the `coverage` workflow. Its table is on the Coverage card of the PR page, not in a comment.

Re-measuring the merge-base is usually close to free. On every push to `main`, a separate `Coverage` workflow runs `test:coverage` for every package with the same forwarded args as the PR job, and fills the Nx Cloud cache. On TanStack Source, the `warm` job of the `coverage` workflow fills the forge task cache in the same way. `test:coverage` declares its `coverage/` directory as a task output, so the base-side run restores the cached summaries and does not run the tests again. If that workflow did not finish for the merge-base commit (for example, a newer push to `main` cancelled it), the base-side tests run again. The head run, the base run, the `warm` job in `.source/workflows/coverage.ts`, and the unit test step of `.source/workflows/pr.ts` all take their `--` args from `.source/coverage-shared.ts`: Nx hashes them, so any difference causes a cache miss.

### If the job says coverage fell under 60%

Add tests covering the code you changed, so each metric is back at 60% or more. That's the whole remedy — there is no number to override. If you genuinely deleted well-tested code and the drop is expected, say so in the PR and a maintainer can merge past the failing check.

Two known limitations:

- Uncovered `.tsx` files can't be remapped by the coverage provider and are dropped from the report with a `Failed to parse ... Excluding it from coverage` warning. `.tsx` files that tests _do_ load are measured normally, so the UI packages read higher than their real coverage.
- `preact-ai-devtools`, `react-ai-devtools`, `solid-ai-devtools`, and `svelte-ai-devtools` have no tests, so they have no `test:coverage` script. The collect step fails when a measured package reports 0 statements. Add the script back when the package gets tests.

A **new package that defines `test:coverage`** shows as `new` and cannot fail the comparison. Packages without that script are not measured.

If a package was measured on the base commit and has no summary on this PR, the job fails. A crashing `test:coverage` suite on either side also fails the job. It is not treated as `new`.

## Generate a React playground

You need a TanStack Start chat app to try a feature. Do not copy `examples/ts-react-chat`. Run the generator.

1. From the repo root, run `pnpm nx g @tanstack/workspace-plugin:react-app <name>`.
2. Run `pnpm install`.
3. Copy `examples/<name>/.env.example` to `examples/<name>/.env.local` and add a key.
4. Run `pnpm --filter <name> dev` (port 3100).
5. Change the index route for the feature. If the server must change, change `/api/chat`.

Do not commit the new example unless you mean to keep it as a lasting example.

## TypeScript configuration

There is a single `tsconfig.base.json` at the repo root with the shared `compilerOptions`. Every package extends it and overrides only what's unique to that package (e.g. `outDir`, JSX runtime, framework lib).

The standardised per-package shape is:

```jsonc
{
  "extends": "../../../tsconfig.base.json",
  "compilerOptions": {
    "outDir": "dist",
    // + package-specific overrides only
  },
  "include": ["src", "tests"],
  "exclude": ["node_modules", "dist"],
}
```

Tests are included in typecheck. `vite.config.ts` / `vitest.config.ts` are not — they're tooling configs typechecked by the build tools themselves.

## Adding a unit test

- Place tests under `packages/<pkg>/tests/` with the suffix `.test.ts` (or `.test.tsx` for JSX).
- Vitest's defaults discover anything matching `**/*.{test,spec}.?(c|m)[jt]s?(x)` — no per-package config is needed.
- Tests are typechecked by `tsc` and linted by oxlint.

## Adding E2E test coverage (required)

**Every feature, bug fix, or behaviour change MUST have E2E coverage.** See `testing/e2e/README.md` for the full guide. Quick reference:

| Change type                            | What to add                                                              |
| -------------------------------------- | ------------------------------------------------------------------------ |
| New provider adapter                   | Add provider to `feature-support.ts` + `test-matrix.ts`. Tests auto-run. |
| New feature (e.g. new generation type) | Add to types, feature config, support matrix, fixture, spec file.        |
| Chat / streaming bug fix               | Test case in `chat.spec.ts` or `tools-test/`.                            |
| Tool system change                     | Scenario in `tools-test-scenarios.ts` + spec.                            |
| Middleware change                      | Test in `middleware.spec.ts`.                                            |
| Client-side change (useChat etc.)      | Test covering the observable behavior change.                            |

Run the suite locally with `pnpm test:e2e`. Record real LLM fixtures with `OPENAI_API_KEY=sk-... pnpm --filter @tanstack/ai-e2e record`.

## Oracle tests

An oracle test checks a law: a rule that the code must keep for every generated input. It compares the production code with a small model of that rule. The tests use `@tanstack/oracles` and `fast-check`. The oracle files are:

- `packages/ai/tests/chat-reload*.oracle.test.ts`: 5 files. They share the histories, the model and the driver in `chat-reload.oracle-model.ts`.
- `packages/ai/tests/chat-snapshot.oracle.test.ts`
- `packages/ai-persistence/tests/subagent-reload.oracle.test.ts`

The `oracles` CI job checks each package that has oracles, when your PR affects that package. It runs `oracle-gaps`, which also makes small changes to the code that the oracles own. On a PR it judges only the lines the PR changes. The `oracles-sweep` workflow judges every owned line after each push to `main`. A gap is one of these changes that no law notices. The job fails when:

- `oracle-gaps` exits with a code that is not 0.
- A law fails. The report is then provisional.
- The check finds 1 gap or more.

### If the `oracles` job is red

1. Read the job log. It ends with `summary.md`, the report of the run.
2. For a failed law, copy the `Replay:` line from the log. Run it from the repository root. It runs `pnpm exec oracle-replay` with the seed of the failure.
3. Fix the production code. Then run the `Replay:` line again until it passes.
4. For a gap, widen the histories or the check of the oracle until a law notices the change.
5. Run the gap check again on your machine. Copy the `part` line for your source file from `oracleGapCheck` in `.source/oracle-gap-check.ts`. Add `--only <id>` to check one gap, or `--diff-base origin/main` to check only your changed lines. For `packages/ai`:

   ```bash
   pnpm exec oracle-gaps --package packages/ai --source src/activities/chat/messages.ts,src/activities/chat/stream/processor.ts,src/activities/chat/index.ts,src/utilities/subagent-wire.ts --config vitest.oracle.config.ts --seed 1 --contexts 2
   ```

Never weaken an oracle. Do not add a skip, a `test.fails`, or a loosened expectation. A change to a law needs the approval of a maintainer.

### Add an oracle to another package

1. Name the file `packages/<pkg>/tests/<name>.oracle.test.ts`. When the package's `vite.config.ts` includes `tests/**/*.test.ts`, `test:lib` also runs the file.
2. Copy `packages/ai/vitest.oracle.config.ts` into the package. It selects only the oracle files.
3. Add a `part` line for each owned source file to `oracleGapCheck` in `.source/oracle-gap-check.ts`: the project name, the package folder, the source file, and the workspace packages to build first. Then add one cell for each new part to the `matrix` of the `oracles` job in `.source/workflows/pr.ts` and of the `sweep` job in `.source/workflows/oracles-sweep.ts`.

For the agent workflow and the oracle skills, read the oracles block in [AGENTS.md](./AGENTS.md).

## Documentation (required when relevant)

If the change is user-facing, update `docs/` in the same PR. Do not ship the code now and the docs later.

User-facing means a caller can see or do something new or different:

- New or changed public API (exports, types, flags, env vars)
- New or changed behaviour
- New adapter capability
- Changed defaults, errors, or documented contracts

Skip docs only when nothing user-facing changed (CI, internal tests, same-behaviour refactors, agent files). Write that reason in the PR body.

## Changesets (required on the PR)

Any PR that changes a published package MUST include a changeset file on that PR. Run this before you open the PR:

```bash
pnpm changeset
```

Pick the affected packages and the bump type:

- **patch**: bug fix, internal refactor, perf, docs in package, no API change.
- **minor**: new public API, new opt-in behaviour, backwards-compatible enhancement.
- **major**: breaking change to a published API surface. Coordinate with maintainers first.

Do not add the changeset after review as a follow-up. It belongs in the first push of the PR.

Skip a changeset only when the PR does not change published packages (docs, CI, examples, testing, contributing). Tick the docs/CI/dev-only box on the PR template.

The defensive `ignore` list in `.changeset/config.json` blocks accidental publication from examples/testing/codemods even if `"private": true` is ever dropped.

## Branches and commits

- Branch off `main`. Name the branch after the change (`fix/openai-streaming-eof`, `feat/anthropic-cache-control`).
- Conventional Commits aren't strictly enforced, but follow the prefixes you see in `git log`: `feat:`, `fix:`, `docs:`, `refactor:`, `chore:`, `ci:`.
- Keep commits logical. The repo prefers a few coherent commits over one giant squash.

## Pull request flow

1. Push your branch and open a PR against `main`.
2. Fill the PR template. Tick **docs** and **changeset** honestly, or say why you skipped them.
3. CI runs: `pnpm test:pr` (sherif workspace check, knip dead-code, docs link verification, oxlint, unit tests, typecheck, the React Native smoke when `ai-react` or its dependencies change, build artifacts, build), the `Coverage` regression gate, and the full E2E suite. On TanStack Source the `pr` workflow runs `pnpm test:pr:sharded`, then the unit tests as `test:coverage` (or `test:lib` where a project has no `test:coverage` target), plus the `ai-harness` unit tests in 3 shards.
4. Address review comments.
5. A maintainer merges. Releases are cut via Changesets. Your changeset entry lands in the next release.

The PR template lists the steps. The `Test plan` section is required — describe how a reviewer can verify your change.

### Automated Grok review

A Grok agent reviews non-draft PRs into `main` automatically when they open or sync. The first lines of the bot's comment say it is automated. It is not a maintainer review.

The bot sets exactly one of these labels:

- `ai-rejected` — the change is not useful, or it does not fix the claimed bug.
- `ai-needs-work` — the review listed fixes, but they are not on the branch yet (often a fork with maintainer edits off).
- `ai-ready` — the bot thinks a maintainer can merge after they Approve.

The bot never GitHub-approves and never merges. The `ready-to-merge` label still means a human approval plus green CI.

If the bot pushes, it only commits bugs and suggestions the review listed. Roster maintainers can request one run by writing `/ai-review`. Anyone with write access can use Actions (`workflow_dispatch`) on `main`. For a first-time fork contributor, GitHub holds the automatic run. A maintainer writes `/ai-review`, and the bot approves the waiting checks after a clean scan.

The bot checks the PR before Grok starts. It blocks sensitive automation, agent instructions, symlinks, binary files, new executable files, new dependencies, lockfile changes, and incomplete patches. A blocked PR gets a bot comment with the reasons and no verdict label. Grok runs in a disposable Docker container without the bot's GitHub token. The host validates Grok's patch before it applies or pushes any edit.

## Adding a new provider adapter

The pattern lives in `packages/ai-openai/`, `packages/ai-anthropic/`, `packages/ai-gemini/`, etc. New core adapters typically:

1. Create `packages/ai-<provider>/` with `package.json`, `tsconfig.json`, `src/`, `tests/`, `README.md`. Copy structure from an existing adapter. The README must start with the TanStack AI `<picture>` banner from `packages/ai/README.md` (`https://tanstack.com/api/readme/ai.png`). Do not use `media/header_ai.png`.
2. Implement tree-shakeable adapter exports under `src/adapters/` (`text.ts`, `embed.ts`, `summarize.ts`, etc.).
3. Add `model-meta.ts` so per-model type safety works.
4. Wire the provider into `testing/e2e/feature-support.ts` and `testing/e2e/test-matrix.ts`. Existing provider-coverage tests pick it up automatically.
5. Record fixtures (`OPENAI_API_KEY=... pnpm --filter @tanstack/ai-e2e record`) — or write deterministic ones by hand. **No real API keys at test time.**
6. Update `docs/` for the adapter, and add a `pnpm changeset` entry on the same PR.

If you're building a community/third-party adapter that lives outside this repo, follow `docs/community-adapters/guide.md` instead.

## Known gaps

- **Vue/Svelte SFCs are not currently linted.** Our linter doesn't yet support `.vue`/`.svelte` parsers in the toolchain we use; the script blocks inside those files rely on TypeScript and tests for safety. If you're touching a `.svelte` or `.vue` file, lean on `tsc` / `svelte-check` / `vue-tsc` and explicit tests.
- **Build configs (`vite.config.ts`, `vitest.config.ts`) are not in the `tsc` typecheck pass.** They're typechecked at build time by vite/vitest themselves. If you make changes there, run `pnpm build` or `pnpm test:lib` to surface issues.

## Reporting issues / getting help

- Bugs: first search the [open and closed issues](https://github.com/TanStack/ai/issues?q=is%3Aissue), then use the [bug report template](https://github.com/TanStack/ai/issues/new?template=bug_report.yml) with a minimal reproduction if the bug has not already been reported.
- Questions / discussions: [TanStack Discord](https://tlinz.com/discord).
- Security: follow the disclosure process in `SECURITY.md` (if applicable) or email the maintainers directly.

## Code of Conduct

By participating you agree to abide by our [Code of Conduct](./CODE_OF_CONDUCT.md).
