// The full oracle gap check, on every push to main. A pull request judges only the lines it changes (the `oracles`
// job of pr.ts), so this run finds a gap in owned code that no pull request touched. It runs every owned line, which
// takes longer than a pull request job can run, so the job gets the longest time limit.
import { defineWorkflow, push, setup } from '@tanstack-source/ci'
import { oracleGapCheck, oracleStoreCache } from '../oracle-gap-check.ts'

export default defineWorkflow('oracles-sweep', {
  on: [push({ branches: ['main'] })],
}).job('sweep', {
  // The browser image has the Chromium of Playwright. `pnpm install` runs the `playwright install chromium`
  // postinstall of testing/e2e, which then downloads nothing.
  image: 'browser',
  timeoutMinutes: 360,
  // The gap check holds every oracle test in memory: the default size ran out of memory.
  size: 'xlarge',
  // One cell for each `part` line of the gap check script in .source/oracle-gap-check.ts. Its saved evidence store
  // starts the cells of a pull request warm.
  matrix: { shard: [1, 2, 3, 4, 5, 6] },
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
      name: 'Restore the oracle evidence store',
      do: (ctx) => oracleStoreCache(ctx, String(ctx.matrix.shard)),
    },
    {
      name: 'Run the full oracle gap check',
      do: (ctx) =>
        ctx.sh`ORACLE_SHARD=${ctx.matrix.shard} bash -ec ${oracleGapCheck}`,
    },
  ],
})
