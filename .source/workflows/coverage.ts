// The `Coverage` job of .github/workflows/pr.yml and the run of .github/workflows/coverage.yml, on TanStack Source.
// The coverage job compares the coverage of a pull request with its merge base, and writes the report
// to the surface card of the workflow. The warm job fills the task cache of the forge on pushes to main,
// because Source has no Nx Cloud. Then the merge-base run of a pull request is mostly cache hits.
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineWorkflow, pullRequest, push, setup } from '@tanstack-source/ci'
import type { StepContext } from '@tanstack-source/ci'

// npm for packages and pnpm, nodejs.org when .nvmrc names another Node than the image,
// and the Playwright CDNs when the locked Playwright changes.
const egress = [
  'registry.npmjs.org',
  // The pinned @tanstack/oracles tarball in pnpm-lock.yaml.
  'pkg.pr.new',
  'nodejs.org',
  'cdn.playwright.dev',
  // cdn.playwright.dev redirects the Chrome download of Playwright 1.65 here.
  'storage.googleapis.com',
  'playwright.download.prss.microsoft.com',
]

// Nx puts the args after `--` in the task hash. Keep them identical to pr.yml and coverage.yml,
// or the merge-base run does not get the cache that the warm job fills.
const vitestArgs = [
  '--coverage.reporter=json-summary',
  '--coverage.include=src/**',
]

// Outside the checkout: the merge-base checkout can remove or change the scripts,
// and the pull request can change them. Both runs and the compare use these copies.
const temp = join(tmpdir(), 'coverage')
const files = {
  check: join(temp, 'coverage-check.mjs'),
  failedLogs: join(temp, 'print-failed-nx-logs.mjs'),
  head: join(temp, 'cov-head'),
  base: join(temp, 'cov-base'),
  report: join(temp, 'coverage-report.md'),
}

// The report starts with the marker of the PR comment on GitHub and a `## Coverage` heading.
// The surface card has its own title, so it needs neither.
const reportMarker = /^<!-- coverage-report -->\n(## Coverage\n\n)?/

// Coverage runs no browser. An old base commit can still have the `playwright install` postinstall
// of testing/e2e, so turn it off before the install, as pr.yml does.
const skipPlaywrightInstall = `
import { readFileSync, writeFileSync } from "node:fs"
const path = "testing/e2e/package.json"
const pkg = JSON.parse(readFileSync(path, "utf8"))
const script = pkg.scripts && pkg.scripts.postinstall
if (typeof script === "string" && script.includes("playwright install")) {
  pkg.scripts.postinstall = "true"
  writeFileSync(path, JSON.stringify(pkg, null, 2) + "\\n")
}
`

// The packages to measure, decided once, so that the base run measures what the head run does.
let projects: Array<string> = []
const hasProjects = () => projects.length > 0

// The sorted names that `nx show projects --json` printed.
function projectNames(stdout: string) {
  const names: unknown = JSON.parse(stdout)
  if (!Array.isArray(names)) {
    throw new Error(`nx show projects did not print a JSON array: ${stdout}`)
  }
  return names.map(String).sort()
}

// Runs test:coverage for the packages, and collects the summaries into dir.
// On a failure, it prints the logs of the failed tasks, then throws.
// With `onBase`, a failure does not throw: a test that fails on the merge base
// says nothing about the PR, and a PR that fixes it must still pass. The failed
// package writes no summary, so the compare reports it as new.
async function measure(
  ctx: StepContext,
  names: Array<string>,
  dir: string,
  onBase = false,
) {
  const list = names.join(',')
  const run = await ctx.sh
    .nothrow`pnpm exec nx run-many --targets=test:coverage --projects=${list} --outputStyle=static -- ${vitestArgs}`
  if (run.code !== 0) {
    await ctx.sh`node --disable-warning=ExperimentalWarning ${files.failedLogs} --cache .nx/cache --data .nx/workspace-data || echo ${'Could not print failed task logs'}`
    if (!onBase) {
      throw new Error(`test:coverage failed with exit code ${run.code}`)
    }
    await ctx.sh`echo ${'test:coverage failed on the merge base. The failed packages have no base numbers.'}`
    await ctx.sh`node ${files.check} --collect ${dir}`
    return
  }
  await ctx.sh`node ${files.check} --collect ${dir} --expect ${list}`
}

export default defineWorkflow('coverage', {
  on: [pullRequest(), push({ branches: ['main'] })],
})
  .job('coverage', {
    if: (ctx) => ctx.event === 'pull_request',
    // The browser image has the Chromium of Playwright 1.57.0. `pnpm install` runs the
    // `playwright install chromium` postinstall of testing/e2e, which then downloads nothing.
    image: 'browser',
    // `nx affected` compares with the base commit, so the job needs the history.
    checkout: { depth: 0 },
    timeoutMinutes: 60,
    // Nx Cloud is off, so Nx uses the task cache of the forge, and the job needs no secret.
    // One Vitest worker, as on GitHub.
    env: { NX_NO_CLOUD: 'true', VITEST_MAX_WORKERS: '1' },
    egress,
    steps: [
      setup.node(),
      setup.pnpm(),
      { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
      {
        name: 'Stage the coverage scripts',
        do: (ctx) =>
          ctx.sh`mkdir -p ${temp} && cp scripts/coverage-check.mjs scripts/print-failed-nx-logs.mjs ${temp}`,
      },
      {
        // `--with-target` keeps out the projects with no test:coverage, so a docs-only
        // pull request gives an empty list and no error.
        name: 'Resolve affected packages',
        do: async (ctx) => {
          const { stdout } =
            await ctx.sh`pnpm exec nx show projects --affected --with-target=test:coverage --exclude='examples/**,testing/**' --json`
          projects = projectNames(stdout)
          if (hasProjects()) {
            await ctx.sh`echo ${`Measuring: ${projects.join(',')}`}`
            return
          }
          await ctx.surface.set('coverage', {
            title: 'Coverage',
            markdown:
              'No affected package has a `test:coverage` target, so nothing was measured.',
          })
        },
      },
      {
        // The PR test job runs this target and stores its outputs in the shared Nx task cache.
        // This cache lookup restores the existing head summaries instead of rerunning head tests.
        name: 'Restore coverage for this PR',
        if: hasProjects,
        do: async (ctx) => {
          await ctx.sh`rm -rf packages/*/coverage`
          await measure(ctx, projects, files.head)
        },
      },
      {
        name: 'Coverage for the merge base',
        if: hasProjects,
        do: async (ctx) => {
          await ctx.sh`git checkout --force --detach "$NX_BASE"`
          // coverage/ is gitignored, so the checkout keeps the results of the PR.
          // Without this, the base collection reads the numbers of the head again.
          await ctx.sh`rm -rf packages/*/coverage`
          await ctx.sh`if [ -f testing/e2e/package.json ]; then node --input-type=module -e ${skipPlaywrightInstall}; fi`
          await ctx.sh`pnpm install --frozen-lockfile`
          // A package that has no test:coverage on the base commit is new, as on GitHub.
          const { stdout } =
            await ctx.sh`pnpm exec nx show projects --with-target=test:coverage --json`
          const available = new Set(projectNames(stdout))
          const baseProjects = projects.filter((name) => available.has(name))
          if (baseProjects.length === 0) {
            await ctx.sh`echo ${'No affected package has test:coverage on the base commit. All of them are new.'}`
            await mkdir(files.base, { recursive: true })
            return
          }
          await measure(ctx, baseProjects, files.base, true)
        },
      },
      {
        // The card shows the report also when the compare fails.
        name: 'Compare',
        if: hasProjects,
        do: async (ctx) => {
          const compare = await ctx.sh
            .nothrow`node ${files.check} --base ${files.base} --head ${files.head} --report ${files.report}`
          if (existsSync(files.report)) {
            const report = await readFile(files.report, 'utf8')
            await ctx.surface.set('coverage', {
              title: 'Coverage',
              markdown: report.replace(reportMarker, ''),
            })
          }
          if (compare.code !== 0) {
            throw new Error(
              `coverage-check.mjs failed with exit code ${compare.code}`,
            )
          }
        },
      },
    ],
  })
  .job('warm', {
    if: (ctx) => ctx.event === 'push',
    // The same image, env and egress as the coverage job, so both jobs make the same cache keys.
    image: 'browser',
    timeoutMinutes: 60,
    env: { NX_NO_CLOUD: 'true', VITEST_MAX_WORKERS: '1' },
    egress,
    steps: [
      setup.node(),
      setup.pnpm(),
      { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
      {
        name: 'Run Coverage',
        do: (ctx) =>
          ctx.sh`pnpm exec nx run-many --targets=test:coverage --exclude='examples/**,testing/**' -- ${vitestArgs}`,
      },
    ],
  })
