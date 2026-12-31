import { expect, test } from './fixtures'
import { sendMessage, waitForAssistantText } from './helpers'

test.describe('genUI middleware + pluggable adapters', () => {
  test('streams native A2UI surfaces through @tanstack/ai-a2ui', async ({
    page,
    testId,
    aimockPort,
  }) => {
    await page.goto(
      `/gen-ui-test?mode=a2ui&testId=${encodeURIComponent(testId)}&aimockPort=${aimockPort}`,
    )

    await sendMessage(page, '[gen-ui] a2ui')
    await waitForAssistantText(page, 'Rendered A2UI weather surface.')

    const activity = page.getByTestId('activity-message')
    await expect(activity).toHaveCount(1)
    await expect(activity).toHaveAttribute('data-activity-type', 'a2ui-surface')

    const surface = page.getByTestId('gen-ui-surface')
    await expect(surface).toHaveCount(1)
    await expect(surface).toHaveAttribute('data-surface-id', 'weather-a2ui')
    await expect(surface).toHaveAttribute('data-surface-status', 'ready')
    await expect(surface).toContainText('"city":"Portland"')
    await expect(surface).toContainText('"temp":"68F"')
  })

  test('preserves A2UI data when deleting missing nested paths', async ({
    page,
    testId,
    aimockPort,
  }) => {
    await page.goto(
      `/gen-ui-test?mode=a2ui&testId=${encodeURIComponent(testId)}&aimockPort=${aimockPort}`,
    )

    await sendMessage(page, '[gen-ui] a2ui-delete-missing')
    await waitForAssistantText(page, 'Preserved A2UI weather surface.')

    const surface = page.getByTestId('gen-ui-surface')
    await expect(surface).toHaveAttribute('data-surface-status', 'ready')
    const { dataModel } = JSON.parse(await surface.innerText()).extra
    expect(dataModel).toEqual({ city: 'Portland', temp: '68F' })
    await expect(surface).not.toContainText('"missing"')
  })

  test('streams Standard UI surfaces through @tanstack/ai-standard-ui', async ({
    page,
    testId,
    aimockPort,
  }) => {
    await page.goto(
      `/gen-ui-test?mode=standard-ui&testId=${encodeURIComponent(testId)}&aimockPort=${aimockPort}`,
    )

    await sendMessage(page, '[gen-ui] standard-ui')
    await waitForAssistantText(page, 'Rendered Standard UI form surface.')

    const activity = page.getByTestId('activity-message')
    await expect(activity).toHaveCount(1)
    await expect(activity).toHaveAttribute('data-activity-type', 'standard-ui')

    const surface = page.getByTestId('gen-ui-surface')
    await expect(surface).toHaveCount(1)
    await expect(surface).toHaveAttribute('data-surface-id', 'signup-standard')
    await expect(surface).toHaveAttribute('data-surface-status', 'ready')
    await expect(surface).toContainText('"name":"Ada"')
  })

  test('streams custom roll-your-own adapter surfaces via defineGenUIAdapter', async ({
    page,
    testId,
    aimockPort,
  }) => {
    await page.goto(
      `/gen-ui-test?mode=custom&testId=${encodeURIComponent(testId)}&aimockPort=${aimockPort}`,
    )

    await sendMessage(page, '[gen-ui] custom')
    await waitForAssistantText(page, 'Rendered custom metric card.')

    const activity = page.getByTestId('activity-message')
    await expect(activity).toHaveCount(1)
    await expect(activity).toHaveAttribute(
      'data-activity-type',
      'e2e.metric-card',
    )

    const surface = page.getByTestId('gen-ui-surface')
    await expect(surface).toHaveCount(1)
    await expect(surface).toHaveAttribute('data-surface-id', 'metric-card')
    await expect(surface).toHaveAttribute('data-surface-status', 'ready')
    await expect(surface).toContainText('"title":"Build Status"')
    await expect(surface).toContainText('"value":"Green"')
  })
})
