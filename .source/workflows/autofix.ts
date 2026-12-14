// The autofix.ci app of .github/workflows/autofix.yml, on TanStack Source.
// On pull requests only, the job runs `pnpm format`, then `fixup()` sends the changed files back as a fixup.
// The job passes whether or not `pnpm format` changed files.
import { defineWorkflow, fixup, pullRequest, setup } from '@tanstack-source/ci'

export default defineWorkflow('autofix', {
  on: [pullRequest()],
}).job('autofix', {
  // The browser image has the Chromium of Playwright 1.57.0. `pnpm install` runs the
  // `playwright install chromium` postinstall of testing/e2e, which then downloads nothing.
  image: 'browser',
  // Nx Cloud is off, so Nx uses the task cache of the forge, and the job needs no secret.
  env: { NX_NO_CLOUD: 'true' },
  // npm for packages and pnpm, nodejs.org when .nvmrc names another Node than the image,
  // and the Playwright CDNs when the locked Playwright changes.
  egress: [
    'registry.npmjs.org',
    // The pinned @tanstack/oracles tarball in pnpm-lock.yaml.
    'pkg.pr.new',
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
    { name: 'Fix formatting', run: 'pnpm format' },
    // `fixup()` fails the job when a file in .source/ changed. The autofix.ci app on GitHub
    // also leaves .github/workflows alone. Format those files by hand.
    { name: 'Keep .source unchanged', run: 'git checkout -- .source' },
    fixup({ message: 'ci: apply automated fixes' }),
  ],
})
