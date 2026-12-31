// The `Test` check of .github/workflows/pr.yml, on TanStack Source.
// The Coverage job of pr.yml runs as .source/workflows/coverage.ts. The preview job publishes the packages of the pull
// request into the assets of the repository, like the Preview job of pr.yml does with pkg.pr.new.
import { projectNames, vitestArgs } from '../coverage-shared.ts'
import {
  defineWorkflow,
  packagePreview,
  pullRequest,
  setup,
} from '@tanstack-source/ci'

// The gap check of the oracles of @tanstack/ai. The Nx check is outside the if, so that an Nx error fails the step.
// The oracle files import the dist of the workspace dependencies of @tanstack/ai, so these build first (Nx builds
// their own dependencies through ^build). --source takes one comma list: a repeated --source keeps only the last.
// --contexts 2 keeps the check on 2 of the 4 vCPU, so the Nx daemon and the shell keep the rest. oracle-gaps exits
// 0 also when it finds gaps, so the step reads its last `done` line: only `done completed, 0 gaps` passes, and a
// provisional report (a failing oracle) fails. The step prints summary.md in each case where it exists. A branch
// without the oracle config has no oracle to check, so the step ends there.
const oracleGapCheck = `
affected=$(pnpm exec nx show projects --affected --projects=@tanstack/ai --json)
if ! echo "$affected" | grep -q '"@tanstack/ai"'; then
  echo "@tanstack/ai is not affected: no oracle gap check."
  exit 0
fi
if [ ! -f packages/ai/vitest.oracle.config.ts ]; then
  echo "packages/ai has no oracle config: no oracle gap check."
  exit 0
fi
pnpm exec nx run-many -t build --projects=@tanstack/ai-utils,@tanstack/ai-event-client
log=$(mktemp)
set -o pipefail
code=0
pnpm exec oracle-gaps --package packages/ai --source src/activities/chat/messages.ts,src/activities/chat/stream/processor.ts --config vitest.oracle.config.ts --seed 1 --contexts 2 2>&1 | tee "$log" || code=$?
last=$(grep '^oracle-gaps: done ' "$log" | tail -n 1 || true)
report=$(echo "$last" | sed -n 's/.*, report //p')
if [ -n "$report" ] && [ -f "$report" ]; then cat "$report"; fi
if [ "$code" -ne 0 ]; then
  echo "oracle-gaps exited with code $code."
  exit "$code"
fi
case "$last" in
  "oracle-gaps: done completed, 0 gaps, report "*) ;;
  *)
    echo "The gap check must end with 0 gaps. Its last done line: $last"
    exit 1
    ;;
esac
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
      // test:pr without the unit tests: the next two steps run them, and the harness job runs those of ai-harness.
      { name: 'Run Checks', run: 'pnpm run test:pr:sharded' },
      {
        // The coverage job of coverage.ts runs the same tasks with the same args, so the job that runs them second
        // restores them from the task cache. Not ai-harness: its unit tests run in the harness job.
        name: 'Run unit tests with coverage',
        do: (ctx) =>
          ctx.sh`VITEST_MAX_WORKERS=1 pnpm exec nx affected --targets=test:coverage --exclude='examples/**,testing/**,@tanstack/ai-harness' -- ${vitestArgs}`,
      },
      {
        // The projects that the step above does not run: the examples, testing/, and each package with no
        // test:coverage target. ai-harness has that target, so it stays out.
        name: 'Run the other unit tests',
        do: async (ctx) => {
          const { stdout } =
            await ctx.sh`pnpm exec nx show projects --with-target=test:coverage --exclude='examples/**,testing/**' --json`
          await ctx.sh`VITEST_MAX_WORKERS=1 pnpm exec nx affected --targets=test:lib --exclude=${projectNames(stdout).join(',')}`
        },
      },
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
