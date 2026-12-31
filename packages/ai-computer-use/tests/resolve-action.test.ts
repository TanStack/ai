import { describe, expect, it } from 'vitest'
import { runComputerAction } from '../src/actions'
import { toProviderCall } from '../src/resolve-action'
import { createDriver } from './driver'
import type { ResolvedAction } from '../src/resolve-action'

/** Converts the action for the provider, then runs the call on a driver. */
async function runOn(provider: string, action: ResolvedAction) {
  const { driver, calls } = createDriver()
  await runComputerAction(
    driver,
    toProviderCall(provider, action, driver.display).input,
  )
  return calls
}

const cases: Array<[ResolvedAction, Array<[string, ...Array<unknown>]>]> = [
  [{ type: 'screenshot' }, []],
  [
    { type: 'click', x: 10, y: 20 },
    [['click', 10, 20, { button: 'left', count: 1 }]],
  ],
  [
    { type: 'click', x: 10, y: 20, button: 'right' },
    [['click', 10, 20, { button: 'right', count: 1 }]],
  ],
  [
    { type: 'double_click', x: 5, y: 6 },
    [['click', 5, 6, { button: 'left', count: 2 }]],
  ],
  [{ type: 'type', text: 'TanStack' }, [['type', 'TanStack']]],
  [{ type: 'keypress', keys: ['CTRL', 'S'] }, [['press', ['Control', 's']]]],
  [{ type: 'keypress', keys: [' '] }, [['press', [' ']]]],
  [{ type: 'keypress', keys: ['+'] }, [['press', ['+']]]],
  [
    { type: 'scroll', x: 100, y: 200, scrollX: 0, scrollY: 300 },
    [['scroll', 100, 200, 0, 300]],
  ],
  [{ type: 'move', x: 7, y: 8 }, [['move', 7, 8]]],
  [
    {
      type: 'drag',
      path: [
        { x: 1, y: 2 },
        { x: 30, y: 40 },
      ],
    },
    [
      ['move', 1, 2],
      ['mouseDown', 'left'],
      ['move', 30, 40],
      ['mouseUp', 'left'],
    ],
  ],
]

describe('toProviderCall', () => {
  for (const provider of ['openai', 'anthropic', 'gemini']) {
    it.each(cases)(
      `runs %o the same way through ${provider}`,
      async (action, expected) => {
        expect(await runOn(provider, action)).toEqual(expected)
      },
    )
  }

  it('marks an OpenAI call so the adapter sends it back as a computer_call', () => {
    expect(toProviderCall('openai', { type: 'wait' })).toEqual({
      input: { actions: [{ type: 'wait' }], pending_safety_checks: [] },
      metadata: {
        openaiUserTool: 'computer',
        itemId: expect.stringMatching(/^cu_[0-9a-z]{12,}$/),
      },
    })
  })

  it('rounds an Anthropic scroll to whole scroll steps, at least one', () => {
    const scroll = (scrollY: number) =>
      toProviderCall('anthropic', {
        type: 'scroll',
        x: 0,
        y: 0,
        scrollX: 0,
        scrollY,
      }).input
    expect(scroll(-40)).toMatchObject({
      scroll_direction: 'up',
      scroll_amount: 1,
    })
    expect(scroll(260)).toMatchObject({
      scroll_direction: 'down',
      scroll_amount: 3,
    })
  })

  it('refuses actions that Anthropic cannot express', () => {
    const drag = {
      type: 'drag',
      path: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ],
    } as const
    expect(() => toProviderCall('anthropic', drag)).toThrow(/exactly 2 points/)
    expect(() =>
      toProviderCall('anthropic', {
        type: 'scroll',
        x: 0,
        y: 0,
        scrollX: 10,
        scrollY: 10,
      }),
    ).toThrow(/one axis/)
  })

  it('refuses an action with a field that is not valid', () => {
    expect(() =>
      toProviderCall('openai', { type: 'click', x: Number.NaN, y: 1 }),
    ).toThrow('Invalid computer action: "x" must be a number.')
  })

  it('refuses a Gemini action that cannot be replayed on its grid', () => {
    const display = { width: 1280, height: 800 }
    expect(() =>
      toProviderCall('gemini', { type: 'click', x: 1280, y: 0 }, display),
    ).toThrow('inside the display')
    expect(() =>
      toProviderCall(
        'gemini',
        { type: 'scroll', x: 100, y: 50, scrollX: 1, scrollY: 10 },
        display,
      ),
    ).toThrow('one axis')
    expect(() =>
      toProviderCall(
        'gemini',
        {
          type: 'drag',
          path: [
            { x: 1, y: 2 },
            { x: 3, y: 4 },
            { x: 5, y: 6 },
          ],
        },
        display,
      ),
    ).toThrow('exactly 2 points')
  })

  it('refuses an unsupported provider', () => {
    expect(() => toProviderCall('other', { type: 'screenshot' })).toThrow(
      'actionResolver works with the openai, anthropic and gemini adapters. This chat uses "other".',
    )
  })
})
