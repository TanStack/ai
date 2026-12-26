import { expect, test } from '@playwright/test'
import { findBrowserControl } from '@tanstack/ai-computer-playwright'
import { controlTasks, loadTask } from './tasks.ts'
import { watchScreen } from './screen.ts'

for (const task of controlTasks) {
  test(`finds a ${task.name} after the controls change places`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 480 })
    for (const trial of [0, 1]) {
      await loadTask(page, task, trial)
      const point = await findBrowserControl({
        page,
        role: task.name,
        name: task.label,
      })
      if (!point) throw new Error('Missing target')
      await page.mouse.click(point.x, point.y)
      await expect(page.locator('main')).toHaveText('Done')
    }
  })
}

test('reads a computed name and refuses duplicate, disabled, missing or covered targets', async ({
  page,
}) => {
  const find = () =>
    findBrowserControl({ page, role: 'button', name: 'Preview draft' })
  await page.setContent(
    '<span id="name">Preview draft</span><button aria-labelledby="name">+</button>',
  )
  expect(await find()).toBeDefined()
  await page.setContent(
    '<button onclick="this.textContent=\'Opened\'"><span>Preview draft</span></button>',
  )
  const point = await find()
  if (!point) throw new Error('Missing button with a nested label')
  await page.mouse.click(point.x, point.y)
  await expect(page.getByRole('button')).toHaveText('Opened')
  for (const html of [
    '<button>Preview draft</button><button>Preview draft</button>',
    '<button disabled>Preview draft</button>',
    '<button aria-disabled="true">Preview draft</button>',
    '<button hidden>Preview draft</button>',
    '<button>Preview drafts</button>',
    '<button style="position:absolute;left:-500px">Preview draft</button>',
    '<button>Preview draft</button><div style="position:fixed;inset:0"></div>',
    '<button aria-label="Preview draft"><a href="#">Other action</a></button>',
    '<a href="#">Preview draft</a>',
  ]) {
    await page.setContent(html)
    expect(await find(), html).toBeUndefined()
  }
  await expect(
    findBrowserControl({
      page,
      role: 'button',
      name: 'Preview draft',
      signal: AbortSignal.abort(),
    }),
  ).rejects.toThrow()
})

test('on-demand capture sleeps during model calls and checks again before input', async () => {
  const controller = new AbortController()
  let count = 0
  const screen = watchScreen(
    async () => Buffer.from(String(++count)),
    controller,
    undefined,
    'manual',
  )
  try {
    await screen.screenshot()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(count).toBe(1)
    expect(
      (await screen.guard({ actions: [{ type: 'click', x: 20, y: 30 }] }))
        ?.type,
    ).toBe('abort')
    expect(count).toBe(2)
  } finally {
    controller.abort()
    await screen.done
  }
})
