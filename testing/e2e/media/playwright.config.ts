import { defineConfig } from '@playwright/test'

// Run from testing/e2e with pnpm exec playwright test -c media/playwright.config.ts
const baseURL = 'http://127.0.0.1:38818'
export default defineConfig({
  testDir: '.',
  use: { baseURL },
  webServer: {
    command:
      'pnpm --filter ts-react-media exec vite dev --host 127.0.0.1 --port 38818 --strictPort',
    url: baseURL,
    timeout: 120000,
    reuseExistingServer: !process.env.CI,
  },
})
