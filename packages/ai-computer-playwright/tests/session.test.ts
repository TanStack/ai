import { expect, it, vi } from 'vitest'
import { createPlaywrightComputerDriver } from '../src/index'
import type { Page } from 'playwright-core'
import type { BrowserControls } from '../src/index'

function setup(role: BrowserControls[string] = 'textbox') {
  const element = {
    fill: vi.fn(),
    click: vi.fn(),
    setChecked: vi.fn(),
    dispose: vi.fn(async () => {}),
  }
  const state = {
    actions: [
      role === 'textbox' ? 'fill' : role === 'button' ? 'press' : 'select',
    ],
    focused: false,
    value: '',
  }
  const locator = {
    elementHandles: vi.fn(async () => [element]),
    evaluateAll: vi.fn(async () => ({ ...state })),
  }
  const getByRole = vi.fn(() => locator)
  const page = {
    getByRole,
    viewportSize: () => ({ width: 800, height: 600 }),
  } as unknown as Page
  const { controls } = createPlaywrightComputerDriver({
    page,
    controls: { Title: role },
  })
  if (!controls) throw new Error('Expected a control session')
  return { controls, element, locator, getByRole, state }
}

it('pins one exact target, applies one write per observation, and releases the handle', async () => {
  const { controls, element, locator, getByRole } = setup()
  const step = { type: 'fill', id: 1, text: 'Hello' } as const
  expect(await controls.perform(step)).toBe(false)
  const list = await controls.observe()
  expect(getByRole).toHaveBeenCalledWith('textbox', {
    exact: true,
    name: 'Title',
  })
  expect(list).toEqual([
    {
      name: 'Title',
      role: 'textbox',
      id: 1,
      value: '',
      focused: false,
      actions: ['fill'],
    },
  ])
  expect(await controls.perform(step, undefined, list)).toBe(true)
  expect(await controls.perform(step, undefined, list)).toBe(false)
  expect(element.fill).toHaveBeenCalledExactlyOnceWith(
    'Hello',
    expect.any(Object),
  )
  expect(locator.elementHandles).toHaveBeenCalledTimes(1)
  controls.close()
  expect(element.dispose).toHaveBeenCalledTimes(1)
  expect(await controls.observe()).toBeUndefined()
})

it('fails one read when the page replaces an element, then pins the new one', async () => {
  const { controls, element, locator } = setup()
  const approved = await controls.observe()
  // After a page load the pinned handle no longer matches.
  locator.evaluateAll.mockResolvedValueOnce(undefined as never)
  expect(await controls.observe()).toBeUndefined()
  const step = { type: 'fill', id: 1, text: 'Hello' } as const
  expect(await controls.perform(step, undefined, approved)).toBe(false)
  expect(await controls.observe()).toBeDefined()
  expect(locator.elementHandles).toHaveBeenCalledTimes(2)
  expect(element.dispose).toHaveBeenCalledTimes(1)
  expect(element.fill).not.toHaveBeenCalled()
  controls.close()
})

it('rejects missing and ambiguous matches, changed values and superseded reads', async () => {
  const { controls, element, locator, state } = setup('button')
  const step = { type: 'press', id: 1 } as const
  locator.elementHandles
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([element, element])
  expect(await controls.observe()).toBeUndefined()
  expect(await controls.observe()).toBeUndefined()
  const first = await controls.observe()
  await controls.observe()
  expect(await controls.perform(step, undefined, first)).toBe(false)
  await controls.observe()
  state.value = 'Changed'
  expect(await controls.perform(step)).toBe(false)
  expect(element.click).not.toHaveBeenCalled()
  await controls.observe()
  element.click.mockRejectedValueOnce(new Error('detached'))
  expect(await controls.perform(step)).toBe(false)
  expect(element.click).toHaveBeenCalledOnce()
  locator.evaluateAll.mockRejectedValueOnce(new Error('page closed'))
  expect(await controls.observe()).toBeUndefined()
  await expect(controls.observe(AbortSignal.abort())).rejects.toThrow()
  controls.close()
})

it('uses setChecked and refuses a radio clear', async () => {
  const { controls, element } = setup('radio')
  await controls.observe()
  expect(
    await controls.perform({ type: 'select', id: 1, selected: true }),
  ).toBe(true)
  await controls.observe()
  expect(
    await controls.perform({ type: 'select', id: 1, selected: false }),
  ).toBe(false)
  expect(element.setChecked).toHaveBeenCalledExactlyOnceWith(
    true,
    expect.any(Object),
  )
  controls.close()
})
