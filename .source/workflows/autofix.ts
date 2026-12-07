// The autofix.ci app of .github/workflows/autofix.yml, on TanStack Source.
// On pull requests only, the job runs `pnpm format`, then `fixup()` sends the changed files back as a fixup.
// The steps are placeholders until this config is on main: a PR run takes egress and permissions from the base branch.
import { defineWorkflow, pullRequest, setup } from '@tanstack-source/ci'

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
    {
      name: 'Placeholder',
      run: 'echo "The autofix steps land in the next pull request."',
    },
  ],
})
