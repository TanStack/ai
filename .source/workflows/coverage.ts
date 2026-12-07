// The `Coverage` job of .github/workflows/pr.yml and the run of .github/workflows/coverage.yml, on TanStack Source.
// The coverage job compares the coverage of a pull request with its merge base, and writes the report
// to the surface card of the workflow. The warm job fills the task cache of the forge on pushes to main,
// because Source has no Nx Cloud. Then the merge-base run of a pull request is mostly cache hits.
// The steps are placeholders until this config is on main: a PR run takes egress and permissions from the base branch.
import { defineWorkflow, pullRequest, push, setup } from '@tanstack-source/ci'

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
      {
        name: 'Placeholder',
        run: 'echo "The coverage steps land in the next pull request."',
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
      {
        name: 'Placeholder',
        run: 'echo "The cache warm steps land in the next pull request."',
      },
    ],
  })
