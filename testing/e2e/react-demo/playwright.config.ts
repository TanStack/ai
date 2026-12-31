import { defineConfig } from '@playwright/test'

// Exercise the actual Start example separately from the SDK fixture app.
// Run with `pnpm --filter @tanstack/ai-e2e test:e2e:react-demo`, after `pnpm build:all`.
const baseURL = 'http://localhost:3511'
export default defineConfig({
  use: { baseURL },
  webServer: {
    command:
      'pnpm --dir ../../../examples/ts-react-chat exec vite dev --port 3511 --strictPort',
    url: baseURL,
    timeout: 120_000,
  },
})
