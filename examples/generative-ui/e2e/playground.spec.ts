import { test, expect } from '@playwright/test'

/**
 * Tier N catalog rendering and §9.3 bounded repair, end to end, without an LLM.
 * The Playground loads a canonical graph fixture straight into the real
 * `GenerativeUIRenderer`, and "Test Repair" runs `validateGraph` over a
 * deliberately malformed graph so the repair path is exercised through the
 * same host renderer the Chat surface uses.
 */

test('renders a canonical Tier N graph in the host renderer', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Playground/ }).click()

  // The default scenario (compare-plans-basic) renders through the catalog.
  await expect(
    page.getByText('Choose the best plan for your deployment scale:'),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Select Pro' }),
  ).toBeVisible()
  // The surface meta shows the fixture's graph id.
  await expect(page.getByText(/g_compare_plans_01/)).toBeVisible()
})

test('bounded repair fixes a malformed graph and reports the fixes', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Playground/ }).click()

  await page.getByRole('button', { name: /Test Repair/ }).click()

  // The banner confirms validateGraph repaired the malformed graph, and lists
  // at least one concrete fix (unknown node degraded, inverted slider swapped,
  // unsafe path dropped — §9.3).
  const banner = page.getByText(/Bounded Repair Applied/)
  await expect(banner).toBeVisible()
  await expect(page.locator('ul li').first()).toBeVisible()
})
