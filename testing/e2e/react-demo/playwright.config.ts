import { defineConfig } from '@playwright/test'

// Exercise the actual Start example separately from the SDK fixture app.
const baseURL = 'http://localhost:3511'
export default defineConfig({
  use: { baseURL },
  webServer: {
    command:
      'pnpm --dir ../../../examples/ts-react-chat exec vite dev --port 3511 --strictPort',
    url: baseURL,
  },
})
