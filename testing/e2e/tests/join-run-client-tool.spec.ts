import { expect, test } from '@playwright/test'
import { sendMessage } from './helpers'

/**
 * joinRun drain after a client-tool replay (issue #1058).
 *
 * The live `streamResponse` path drains queued post-stream actions in
 * `finally`. Rejoin used a different teardown and skipped that drain, so a
 * client-tool result from `joinRun` never went back to the server.
 *
 * This harness holds the first run open until disconnect, like
 * `generation-persistence-resume.spec.ts`. The spec reloads while that run is
 * still producing. On remount the client tails `activeRun` with `joinRun`.
 * `JOIN_OK` is emitted only on the continuation POST that carries the tool
 * result — so a green assertion cannot come from the first stream or from a
 * done-restore.
 *
 * Provider-free: `/api/join-run-client-tool` streams a fixed AG-UI sequence
 * through a `memoryStream` sink (exempt from the aimock policy).
 */

const ALLOW_TOOL_KEY = 'e2e-join-run-client-tool-allow'

test('retries a lost resume without running the client tool again', async ({
  page,
}) => {
  await page.goto(`/join-run-client-tool?threadId=${crypto.randomUUID()}`)
  await expect(page.getByTestId('hydration-marker')).toBeAttached()
  await page.evaluate((key) => sessionStorage.setItem(key, '1'), ALLOW_TOOL_KEY)
  // Block the tool after the first result. Only retrying that result can finish.
  const submissions: Array<unknown> = []
  await page.route('**/api/join-run-client-tool*', async (route) => {
    const request = route.request()
    if (request.method() === 'POST' && request.postDataJSON().resume) {
      submissions.push(request.postDataJSON().resume)
      if (submissions.length === 1) {
        await page.evaluate(
          (key) => sessionStorage.removeItem(key),
          ALLOW_TOOL_KEY,
        )
        return route.abort()
      }
    }
    await route.continue()
  })
  await sendMessage(page, 'continue')
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByTestId('assistant-text')).toContainText('JOIN_OK')
  expect(submissions).toHaveLength(2)
  expect(submissions[1]).toEqual(submissions[0])
})

test.describe('joinRun client-tool continuation (issue #1058)', () => {
  test('a reload mid client-tool run drains the tool result after joinRun', async ({
    page,
  }) => {
    const threadId = `join-run-client-tool-${crypto.randomUUID()}`
    await page.goto(
      `/join-run-client-tool?threadId=${encodeURIComponent(threadId)}`,
    )
    await expect(page.getByTestId('hydration-marker')).toBeAttached()

    await sendMessage(page, 'look up')
    // Wait until the first POST has a hanging client tool in the log. Reloading
    // on `isLoading` alone can beat the producer, so remount would miss
    // `activeRun` and skip `joinRun`.
    await expect(page.getByTestId('client-tool-pending')).toHaveText('true')
    await expect(page.getByTestId('client-tool-ran')).toHaveText('false')
    await expect(page.getByTestId('assistant-text')).not.toContainText(
      'JOIN_OK',
    )

    await page.reload()
    await expect(page.getByTestId('hydration-marker')).toBeAttached()
    await expect(page.getByTestId('pending-interrupts')).toHaveText('true')
    // Unlock the tool only after remount. The execute polls this flag, so a
    // late first-page chunk cannot finish before unload and drain the live path.
    await page.evaluate((key) => {
      sessionStorage.setItem(key, '1')
    }, ALLOW_TOOL_KEY)

    await expect(page.getByTestId('assistant-text')).toContainText('JOIN_OK', {
      timeout: 15_000,
    })
    await expect(page.getByTestId('client-tool-ran')).toHaveText('true')
    await expect(page.getByTestId('loading-indicator')).toHaveCount(0)

    await expect(page.getByTestId('pending-interrupts')).toHaveText('false')
    await sendMessage(page, 'later')
    await expect(page.getByTestId('assistant-text')).toContainText('LATER_OK', {
      timeout: 15_000,
    })
  })

  test('a reload mid continuation run joins it, not the parent interrupt (issue #1429)', async ({
    page,
  }) => {
    // The first run pauses on the client tool and the continuation is held.
    // Hydrate then reports the continuation as active AND the parent interrupt
    // as pending (the store commits it only when the continuation ends).
    const threadId = `join-run-continuation-${crypto.randomUUID()}`
    await page.goto(
      `/join-run-client-tool?threadId=${encodeURIComponent(threadId)}`,
    )
    await expect(page.getByTestId('hydration-marker')).toBeAttached()
    await page.evaluate((key) => {
      sessionStorage.setItem(key, '1')
    }, ALLOW_TOOL_KEY)

    await sendMessage(page, 'continue')
    await expect(page.getByTestId('assistant-text')).toContainText('JOIN_OK', {
      timeout: 15_000,
    })

    // Block the tool so a restored parent interrupt cannot produce JOIN_OK
    // again. Only a joinRun replay of the continuation can.
    await page.evaluate((key) => {
      sessionStorage.removeItem(key)
    }, ALLOW_TOOL_KEY)
    await page.reload()
    await expect(page.getByTestId('hydration-marker')).toBeAttached()

    await expect(page.getByTestId('assistant-text')).toContainText('JOIN_OK', {
      timeout: 15_000,
    })
  })
})

test.describe('joinRun replay that starts with reasoning', () => {
  test('a reload mid run keeps the thinking and the answer', async ({
    page,
  }) => {
    const threadId = `join-run-reasoning-${crypto.randomUUID()}`
    await page.goto(
      `/join-run-client-tool?threadId=${encodeURIComponent(threadId)}`,
    )
    await expect(page.getByTestId('hydration-marker')).toBeAttached()

    await sendMessage(page, 'reason')
    // The run is held open after its answer, so the remount sees `activeRun`.
    await expect(page.getByTestId('assistant-text')).toContainText('REASON_OK')

    await page.reload()
    await expect(page.getByTestId('hydration-marker')).toBeAttached()

    // Hydrate returns no messages, so both can only come from the replay.
    await expect(page.getByTestId('assistant-text')).toContainText('REASON_OK')
    await expect(page.getByTestId('assistant-thinking')).toHaveText(
      'Check the order.',
    )
    await expect(page.getByTestId('assistant-message')).toHaveCount(1)
    await expect(page.getByTestId('loading-indicator')).toHaveCount(0)
  })
})
