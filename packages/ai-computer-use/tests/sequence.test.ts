import { fakeText } from '@tanstack/ai/testing'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createComputerUse } from '../src/index'
import { createDriver } from './driver'
import type { ComputerControl, ControlAction, ControlStep } from '../src/index'

function form() {
  const { driver } = createDriver()
  const title: ComputerControl = {
    id: 1,
    role: 'Edit',
    name: 'Title',
    focused: false,
    value: '',
    actions: ['fill', 'focus', 'confirm', 'insert'],
  }
  const save: ComputerControl = {
    id: 2,
    role: 'Button',
    name: 'Save',
    focused: false,
    actions: ['press'],
  }
  const wrap: ComputerControl = {
    id: 3,
    role: 'CheckBox',
    name: 'Wrap',
    focused: false,
    selected: false,
    actions: ['select'],
  }
  const controls = [title, save, wrap]
  const perform = vi.fn(async (action: ControlAction) => {
    if (action.type === 'fill') controls[0] = { ...title, value: action.text }
    if (action.type === 'focus') controls[0] = { ...title, focused: true }
    if (action.type === 'select')
      controls[2] = { ...wrap, selected: action.selected }
    return true
  })
  driver.controls = {
    observe: async () => controls.slice(),
    perform,
    close() {},
  }
  const computer = createComputerUse({ driver, idleTimeout: false })
  return { ...computer, driver, controls, title, save, wrap, perform }
}

const fill = { type: 'fill', name: 'Title', text: 'Draft' } as const
const press = { type: 'press', name: 'Save', verify: () => true } as const

describe('approved steps', () => {
  it('checks effects in order and keeps callbacks for extra restrictions', async () => {
    const { runPlan, perform } = form()
    const seen: Array<string> = []
    const result = await runPlan({
      steps: [fill, { type: 'select', name: 'Wrap', selected: true }, press],
      allow: (_, target) => target.role !== 'Hidden',
      onStep(step) {
        seen.push(step.type)
      },
      verify: (list) =>
        list[0]?.value === 'Draft' && list[2]?.selected === true,
    })
    expect(result).toEqual({ status: 'verified', completed: 3 })
    expect(seen).toEqual(['fill', 'select', 'press'])
    expect(perform).toHaveBeenCalledTimes(3)
  })

  it('does not overwrite existing or unreadable text without an exact starting value', async () => {
    const { runPlan, title, controls, perform } = form()
    for (const value of [undefined, 'Existing']) {
      controls[0] = { ...title, value }
      expect(await runPlan({ steps: [fill] })).toEqual({
        status: 'denied',
        completed: 0,
      })
    }
    expect(perform).not.toHaveBeenCalled()
    expect(await runPlan({ steps: [{ ...fill, from: 'Existing' }] })).toEqual({
      status: 'verified',
      completed: 1,
    })
  })

  it('accepts a verified save that closes the form and an insert that rewrites a field', async () => {
    const { runPlan, perform, controls, title, save, wrap } = form()
    const verify = vi.fn(() => true)
    perform.mockImplementation(async (action) => {
      if (action.type === 'fill') controls[0] = { ...title, value: action.text }
      if (action.type === 'insert')
        controls[0] = {
          ...title,
          value: (controls[0]?.value ?? '') + action.text,
        }
      if (action.type === 'press') controls.splice(0, controls.length)
      return true
    })
    expect(
      await runPlan({
        steps: [
          fill,
          { type: 'insert', name: 'Title', text: '!', verify: () => true },
        ],
        verify,
      }),
    ).toEqual({ status: 'verified', completed: 2 })
    expect(controls[0]?.value).toBe('Draft!')
    expect(verify).toHaveBeenCalledOnce()
    verify.mockClear()
    controls.splice(0, controls.length, { ...title, value: '' }, save, wrap)
    expect(await runPlan({ steps: [fill, press], verify })).toEqual({
      status: 'verified',
      completed: 2,
    })
    expect(controls).toEqual([])
    expect(verify).toHaveBeenCalledOnce()
  })

  it('rechecks the filled value before a later press', async () => {
    const { runPlan, perform, controls, title } = form()
    const result = await runPlan({
      steps: [fill, press],
      onStep() {
        controls[0] = { ...title, value: 'Other' }
      },
    })
    expect(result).toEqual({ status: 'denied', completed: 1 })
    expect(perform).toHaveBeenCalledTimes(1)
  })

  it.each(['mutated', 'duplicated'])(
    'refuses a press after a field is %s',
    async (change) => {
      const { runPlan, perform, controls } = form()
      const result = await runPlan({
        steps: [fill, press],
        onStep() {
          const filled = controls[0]!
          if (change === 'mutated') Object.assign(filled, { value: 'Changed' })
          else controls.push({ ...filled, id: 4 })
        },
      })
      expect(result).toEqual({ status: 'denied', completed: 1 })
      expect(perform).toHaveBeenCalledTimes(1)
    },
  )

  it('stops on a wrong role, a mixed state, a denied action or a failed effect check', async () => {
    const { runPlan, controls, wrap, perform } = form()
    controls[2] = { ...wrap, selected: null }
    expect(
      (
        await runPlan({
          steps: [{ type: 'select', name: 'Wrap', selected: true }],
        })
      ).status,
    ).toBe('denied')
    expect(
      (await runPlan({ steps: [{ ...press, role: 'Link' }] })).status,
    ).toBe('denied')
    expect((await runPlan({ steps: [press], allow: () => false })).status).toBe(
      'denied',
    )
    expect(perform).not.toHaveBeenCalled()
    expect(
      (await runPlan({ steps: [{ ...press, verify: () => false }, press] }))
        .status,
    ).toBe('changed')
    expect(perform).toHaveBeenCalledTimes(1)
  })

  it('validates the complete sequence before any writes', async () => {
    const { runPlan, perform } = form()
    expectTypeOf<{ type: 'press'; name: string }>().not.toExtend<ControlStep>()
    expectTypeOf<{
      type: 'select'
      name: string
      selected: string
    }>().not.toExtend<ControlStep>()
    expect(() => runPlan({ steps: [] })).toThrow('at least one')
    expect(() =>
      // @ts-expect-error Also reject missing effect checks at runtime.
      runPlan({ steps: [fill, { type: 'press', name: 'Save' }] }),
    ).toThrow('verify')
    expect(perform).not.toHaveBeenCalled()
  })

  it.each([
    ['["press","Save"]', 'denied', 0],
    ['["fill","Title","Other"]', 'denied', 0],
    ['["fill","Title","Draft"]', 'unverified', 1],
    [
      '[["fill","Title","Draft"],["press","Save"],["press","Save"]]',
      'denied',
      2,
    ],
  ] as const)(
    'constrains model output %s to the approved steps',
    async (row, status, completed) => {
      const { runPlan, perform } = form()
      const adapter = fakeText()
      adapter.setResponses([{ text: row + '\n{"type":"done"}' }])
      const result = await runPlan({
        steps: [fill, press],
        planner: { task: 'Save a draft', adapter },
      })
      expect(result).toEqual({ status, completed })
      expect(perform).toHaveBeenCalledTimes(completed)
    },
  )

  it('limits the adapter prompt and makes one fallback attempt before any writes', async () => {
    const { runPlan, perform } = form()
    const adapter = fakeText()
    const fallbackAdapter = fakeText()
    const attempts: Array<string> = []
    const prompts: Array<string> = []
    adapter.setResponses([
      ({ request }) => {
        prompts.push(
          JSON.stringify(request.messages).split('Controls: ').at(-1) ?? '',
        )
        return { text: '{"type":"stop"}' }
      },
    ])
    fallbackAdapter.setResponses([
      { text: '["focus","Title"]\n{"type":"done"}' },
    ])
    const result = await runPlan({
      steps: [{ type: 'focus', name: 'Title' }],
      planner: {
        task: 'Focus title',
        adapter,
        fallbackAdapter,
        onPlan: (attempt) => attempts.push(attempt),
      },
    })
    expect(result).toEqual({ status: 'verified', completed: 1 })
    expect(attempts).toEqual(['primary', 'fallback'])
    expect(prompts[0]).toContain('Title')
    expect(prompts[0]).not.toMatch(/Save|Wrap/)
    expect(perform).toHaveBeenCalledTimes(1)
  })
})
