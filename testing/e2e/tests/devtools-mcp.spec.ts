import { test, expect } from './fixtures'
import {
  devtoolsUrl,
  openDevtools,
  selectDevtoolsTab,
  selectHook,
  waitForDevtoolsHarness,
} from './devtools-helpers'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.clear())
})

test('MCP tab shows the servers of a run, their tools, and a skipped server', async ({
  page,
  testId,
  aimockPort,
}) => {
  await page.goto(devtoolsUrl('/devtools-mcp', testId, aimockPort))
  await waitForDevtoolsHarness(page)

  const shop = page.getByRole('region', { name: 'Lenient Shop' })
  await shop.getByRole('button', { name: 'Ask Lenient Shop' }).click()
  await expect(shop).toContainText('The strat guitar costs $1999.')

  // The panel opens after the run, so the servers come from the replay.
  await openDevtools(page)
  await selectHook(page, 'Lenient Shop')
  await selectDevtoolsTab(page, 'MCP')

  const servers = page.getByTestId('ai-devtools-mcp-server')
  await expect(servers).toHaveCount(2)

  const working = servers.first()
  await expect(working).toContainText('guitar-store-mcp-mock')
  await expect(working).toContainText('0.0.1')
  await expect(working.getByTestId('ai-devtools-mcp-error')).toHaveCount(0)
  await expect(
    working
      .getByTestId('ai-devtools-mcp-tool')
      .filter({ hasText: 'get_guitar_price' }),
  ).toContainText('read-only')

  const skipped = servers.last()
  await expect(skipped).toContainText('prefix: typo')
  await expect(skipped.getByTestId('ai-devtools-mcp-tool')).toHaveCount(0)
  await expect(skipped.getByTestId('ai-devtools-mcp-error')).toContainText(
    'no_such_tool',
  )

  // A run without MCP servers does not keep the servers of the run before it.
  await shop.getByRole('button', { name: 'Ask without MCP' }).click()
  await expect(shop).toContainText('Fender Stratocaster')
  await expect(page.getByTestId('ai-devtools-mcp-panel')).toContainText(
    'No MCP servers on this run',
  )
})

test('MCP tab shows which server stopped a run', async ({
  page,
  testId,
  aimockPort,
}) => {
  await page.goto(devtoolsUrl('/devtools-mcp', testId, aimockPort))
  await openDevtools(page)
  await selectHook(page, 'Strict Shop')
  await selectDevtoolsTab(page, 'MCP')

  const panel = page.getByTestId('ai-devtools-mcp-panel')
  await expect(panel).toContainText('No MCP servers on this run')

  const shop = page.getByRole('region', { name: 'Strict Shop' })
  await shop.getByRole('button', { name: 'Ask Strict Shop' }).click()
  await expect(shop).toContainText('no_such_tool')

  await expect(panel.getByTestId('ai-devtools-mcp-server')).toHaveCount(2)
  await expect(panel.getByTestId('ai-devtools-mcp-error')).toHaveCount(1)
  await expect(panel.getByTestId('ai-devtools-mcp-error')).toContainText(
    'no_such_tool',
  )

  // The other chat on the page has not run.
  await selectHook(page, 'Lenient Shop')
  await selectDevtoolsTab(page, 'MCP')
  await expect(panel).toContainText('No MCP servers on this run')
})

test('MCP tab ignores the runs of other browser tabs', async ({
  page,
  context,
  testId,
  aimockPort,
}) => {
  const url = devtoolsUrl('/devtools-mcp', testId, aimockPort)
  await page.goto(url)
  await openDevtools(page)
  await selectHook(page, 'Lenient Shop')
  await selectDevtoolsTab(page, 'MCP')
  const received = page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.addEventListener(
          'tanstack-ai-devtools:mcp:snapshot',
          (event) => {
            const { payload } = (
              event as CustomEvent<{ payload: { servers: Array<unknown> } }>
            ).detail
            // A run sends an empty list before its servers.
            if (payload.servers.length > 0) resolve()
          },
        )
      }),
  )

  // The same chat runs in a second tab. The devtools bus reaches both tabs.
  const otherTab = await context.newPage()
  await otherTab.goto(url)
  await waitForDevtoolsHarness(otherTab)
  await otherTab.getByRole('button', { name: 'Ask Lenient Shop' }).click()

  await received
  await expect(page.getByTestId('ai-devtools-mcp-panel')).toContainText(
    'No MCP servers on this run',
  )
})
