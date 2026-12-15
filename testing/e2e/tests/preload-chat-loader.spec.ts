import { expect, test } from '@playwright/test'
import { collectHydrationErrors } from './helpers'

/**
 * A chat preloaded in a route loader (`docs/persistence/load-chat-in-loader.md`).
 *
 * The `/preload-chat-loader` loader calls a server function that returns
 * `loadChat(...)`. The page passes it to `useChat` as `initialHydration`.
 *
 * Provider-free: `/api/preload-chat-loader` seeds a memory store with a
 * finished thread, so there is no LLM in the loop and nothing to mock.
 */

const ASSISTANT_TEXT = 'This reply came from the route loader.'

test.describe('chat preloaded in a route loader', () => {
  test.describe('server render', () => {
    // No JavaScript: the page shows only what the server rendered.
    test.use({ javaScriptEnabled: false })

    test('the server HTML shows the preloaded messages', async ({ page }) => {
      await page.goto('/preload-chat-loader')

      await expect(page.getByTestId('message-assistant')).toHaveText(
        ASSISTANT_TEXT,
      )
      await expect(page.getByTestId('message-user')).toHaveText(
        'Show me the preloaded chat.',
      )
      await expect(page.getByTestId('is-hydrating')).toHaveText('false')
    })
  })

  test('the client keeps the preloaded messages and sends no hydrate GET', async ({
    page,
  }) => {
    const hydrationErrors = collectHydrationErrors(page)
    // Any GET to the chat endpoint is a hydrate or a resume. The seed makes
    // both unnecessary.
    const hydrateGets: Array<string> = []
    page.on('request', (req) => {
      const isChatGet =
        req.method() === 'GET' &&
        new URL(req.url()).pathname === '/api/preload-chat-loader'
      if (isChatGet) hydrateGets.push(req.url())
    })

    await page.goto('/preload-chat-loader')
    await expect(page.getByTestId('preload-chat-loader-page')).toHaveAttribute(
      'data-hydrated',
      'true',
    )
    // A mount GET starts in the same commit that sets `data-hydrated`. Wait
    // for the network to settle so that a late request still counts.
    await page.waitForLoadState('networkidle')

    await expect(page.getByTestId('message-assistant')).toHaveText(
      ASSISTANT_TEXT,
    )
    await expect(page.getByTestId('is-hydrating')).toHaveText('false')
    expect(hydrateGets).toEqual([])
    expect(hydrationErrors).toEqual([])
  })
})
