import { test, expect } from '@playwright/test'

/**
 * A2UI v0.9 as a parallel inbound ingress, end to end, without an LLM. The
 * A2UI surface feeds canned A2UI operations through `A2uiSurfaceStore`, which
 * translates them into the node graph and renders them with the SAME
 * `GenerativeUIRenderer` the Chat surface uses — proving the "second UI stack,
 * no second renderer" claim. The progressive scenario streams `updateDataModel`
 * ops so bindings resolve and the revision bumps on the fly.
 *
 * Assertions are scoped to `.open-gen-ui-container` (the renderer's root), so
 * they read the rendered graph and not the raw ops JSON shown alongside it.
 */

test('translates A2UI operations into a rendered graph with a2ui provenance', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: /A2UI/ }).click()

  // Default "Flight card" scenario: createSurface + updateComponents + one
  // updateDataModel, with /origin /destination /airline bindings resolved.
  const ui = page.locator('.open-gen-ui-container')
  await expect(ui.getByText('PDX')).toBeVisible()
  await expect(ui.getByText('SFO')).toBeVisible()
  await expect(ui.getByText('United')).toBeVisible()

  // The translated graph carries a2ui provenance (not a native/live graph).
  await expect(page.getByText(/provenance:\s*a2ui/)).toBeVisible()
})

test('streaming updateDataModel ops resolve bindings on the fly', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: /A2UI/ }).click()
  await page.getByRole('button', { name: 'Progressive dashboard' }).click()

  // Components arrive before the data: the /total metric is not yet filled.
  const ui = page.locator('.open-gen-ui-container')
  await expect(ui.getByText('$4,200')).toHaveCount(0)

  // Stream the first updateDataModel op; the value binding now resolves.
  await page.getByRole('button', { name: /push next update/ }).click()
  await expect(ui.getByText('$4,200')).toBeVisible()
})
