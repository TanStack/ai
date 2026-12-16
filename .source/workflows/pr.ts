// The `Test` check of .github/workflows/pr.yml, on TanStack Source.
// The Coverage job of pr.yml runs as .source/workflows/coverage.ts. The preview job publishes the packages of the pull
// request into the assets of the repository, like the Preview job of pr.yml does with pkg.pr.new.
import {
  defineWorkflow,
  packagePreview,
  pullRequest,
  setup,
} from '@tanstack-source/ci'

// The gap check of the oracles of each package that has them. The Nx check is outside the if, so that an Nx error
// fails the step. A package's oracle files import the dist of its workspace dependencies, so these build first (Nx
// builds their own dependencies through ^build). --source takes one comma list: a repeated --source keeps only the
// last. --contexts 2 keeps the check on 2 of the 4 vCPU, so the Nx daemon and the shell keep the rest. The
// @tanstack/ai oracles ran out of the default Node heap, so the check gets a 6 GB heap. oracle-gaps
// exits 0 also when it finds gaps, so the step reads its last `done` line: only `done completed, 0 gaps` passes, and
// a provisional report (a failing oracle) fails. The step prints summary.md in each case where it exists. A package
// that is not affected, or a branch without the package's oracle config, has nothing to check. Every package runs,
// and the step fails at the end when one of them failed.
const oracleGapCheck = `
set -o pipefail
failed=0
check() {
  project=$1 dir=$2 sources=$3 deps=$4
  affected=$(pnpm exec nx show projects --affected --projects="$project" --json)
  if ! echo "$affected" | grep -qF -- "$project"; then
    echo "$project is not affected: no oracle gap check."
    return 0
  fi
  if [ ! -f "$dir/vitest.oracle.config.ts" ]; then
    echo "$dir has no oracle config: no oracle gap check."
    return 0
  fi
  pnpm exec nx run-many -t build --projects="$deps"
  log=$(mktemp)
  code=0
  NODE_OPTIONS=--max-old-space-size=6144 pnpm exec oracle-gaps --package "$dir" --source "$sources" --config vitest.oracle.config.ts --seed 1 --contexts 2 2>&1 | tee "$log" || code=$?
  last=$(grep '^oracle-gaps: done ' "$log" | tail -n 1 || true)
  report=$(echo "$last" | sed -n 's/.*, report //p')
  if [ -n "$report" ] && [ -f "$report" ]; then cat "$report"; fi
  if [ "$code" -ne 0 ]; then
    echo "$project: oracle-gaps exited with code $code."
    failed=1
    return 0
  fi
  case "$last" in
    "oracle-gaps: done completed, 0 gaps, report "*) ;;
    *)
      echo "$project: the gap check must end with 0 gaps. Its last done line: $last"
      failed=1
      ;;
  esac
}
check @tanstack/ai packages/ai src/activities/chat/messages.ts,src/activities/chat/stream/processor.ts,src/activities/chat/index.ts,src/utilities/subagent-wire.ts @tanstack/ai-utils,@tanstack/ai-event-client
check @tanstack/ai-persistence packages/ai-persistence src/subagent-runs.ts @tanstack/ai
exit "$failed"
`

export default defineWorkflow('pr', {
  on: [pullRequest()],
})
  .job('test', {
    // The browser image has the Chromium of Playwright 1.57.0. `pnpm install` runs the
    // `playwright install chromium` postinstall of testing/e2e, which then downloads nothing.
    image: 'browser',
    // `nx affected` compares with the base commit, so the job needs the history.
    // nrwl/nx-set-shas is built in: NX_BASE and NX_HEAD come from ctx.base and ctx.head.
    checkout: { depth: 0 },
    // Nx Cloud is off, so Nx uses the task cache of the forge, and the job needs no secret.
    env: { NX_NO_CLOUD: 'true' },
    // npm for packages and pnpm, nodejs.org when .nvmrc names another Node than the image,
    // and the Playwright CDNs when the locked Playwright changes.
    egress: [
      'registry.npmjs.org',
      'nodejs.org',
      'cdn.playwright.dev',
      // cdn.playwright.dev redirects the Chrome download of Playwright 1.65 here.
      'storage.googleapis.com',
      'playwright.download.prss.microsoft.com',
    ],
    steps: [
      // The steps of TanStack/config/.github/setup: pnpm, Node from .nvmrc, then the install.
      setup.node(),
      setup.pnpm(),
      { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
      // test:pr without the unit tests of ai-harness: the harness job runs them in shards.
      { name: 'Run Checks', run: 'pnpm run test:pr:sharded' },
    ],
  })
  // The unit tests of ai-harness take about 8 min on one Vitest worker, and the test job has no free CPU for more.
  // So they run here, in 3 containers. Each shard installs, then exits early when the pull request does not
  // affect ai-harness.
  .job('harness', {
    image: 'browser',
    checkout: { depth: 0 },
    matrix: { shard: [1, 2, 3] },
    env: { NX_NO_CLOUD: 'true' },
    egress: [
      'registry.npmjs.org',
      'nodejs.org',
      'cdn.playwright.dev',
      // cdn.playwright.dev redirects the Chrome download of Playwright 1.65 here.
      'storage.googleapis.com',
      'playwright.download.prss.microsoft.com',
    ],
    steps: [
      setup.node(),
      setup.pnpm(),
      { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
      {
        name: 'Run ai-harness tests',
        // Only ai-harness runs in this container, so it gets 2 of the 4 vCPU. The Nx check is outside the if, so
        // that an Nx error fails the step and never skips the tests.
        do: (ctx) =>
          ctx.sh`SHARD=${ctx.matrix.shard} bash -ec ${'affected=$(pnpm exec nx show projects --affected --projects=@tanstack/ai-harness --json); if echo "$affected" | grep -q @tanstack/ai-harness; then VITEST_MAX_WORKERS=2 pnpm exec nx run @tanstack/ai-harness:test:lib --shard="$SHARD/3"; else echo "ai-harness is not affected: nothing to test."; fi'}`,
      },
    ],
  })
  // The oracles of @tanstack/ai must leave no gap in the source that they own. The job installs, then exits early
  // when the pull request does not affect @tanstack/ai.
  .job('oracles', {
    image: 'browser',
    checkout: { depth: 0 },
    env: { NX_NO_CLOUD: 'true' },
    egress: [
      'registry.npmjs.org',
      'nodejs.org',
      'cdn.playwright.dev',
      // cdn.playwright.dev redirects the Chrome download of Playwright 1.65 here.
      'storage.googleapis.com',
      'playwright.download.prss.microsoft.com',
    ],
    steps: [
      setup.node(),
      setup.pnpm(),
      { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
      {
        name: 'Run the oracle gap check',
        do: (ctx) => ctx.sh`bash -ec ${oracleGapCheck}`,
      },
    ],
  })
  .job('preview', {
    // The same image and egress as test: pnpm install runs the Playwright postinstall of testing/e2e.
    image: 'browser',
    env: { NX_NO_CLOUD: 'true' },
    egress: [
      'registry.npmjs.org',
      'nodejs.org',
      'cdn.playwright.dev',
      // cdn.playwright.dev redirects the Chrome download of Playwright 1.65 here.
      'storage.googleapis.com',
      'playwright.download.prss.microsoft.com',
    ],
    // Upload the packed packages to package-previews/ in the assets, and keep one comment on the pull request.
    permissions: { packages: 'preview' },
    steps: [
      setup.node(),
      setup.pnpm(),
      { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
      { name: 'Build Packages', run: 'pnpm run build:all' },
      packagePreview({ npm: ['packages/*'] }),
    ],
  })
