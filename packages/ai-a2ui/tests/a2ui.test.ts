import { describe, expect, it } from 'vitest'
import { StreamProcessor, chat, genUI } from '@tanstack/ai'
import { genUiSurfaces } from '@tanstack/ai-client'
import {
  A2UI_ACTIVITY_TYPE,
  a2ui,
  a2uiActionMessage,
  applyA2uiDataUpdate,
  basicCatalog,
  validateA2uiMessages,
} from '../src/index'
import type { StreamChunk, UIMessage } from '@tanstack/ai'
import type { A2uiAdapterOptions } from '../src/index'

type Chunk = Record<string, unknown> & { type: string }

function mockAdapter(...argTurns: Array<unknown>) {
  const calls: Array<{
    tools: Array<{ name: string }>
    systemPrompts: Array<unknown>
    messages: Array<{ role: string; content: unknown }>
  }> = []

  const turns: Array<Array<Chunk>> = [
    ...argTurns.map((args, i) => {
      const n = i + 1
      const id = `call${n}`
      return [
        { type: 'RUN_STARTED', runId: `r${n}`, threadId: 't' },
        {
          type: 'TOOL_CALL_START',
          toolCallId: id,
          toolCallName: 'render_ui',
        },
        {
          type: 'TOOL_CALL_ARGS',
          toolCallId: id,
          delta: JSON.stringify(args),
        },
        { type: 'TOOL_CALL_END', toolCallId: id },
        {
          type: 'RUN_FINISHED',
          runId: `r${n}`,
          threadId: 't',
          finishReason: 'tool_calls',
        },
      ]
    }),
    [
      { type: 'RUN_STARTED', runId: `r${argTurns.length + 1}`, threadId: 't' },
      { type: 'TEXT_MESSAGE_START', messageId: 'm_done', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm_done', delta: 'done' },
      { type: 'TEXT_MESSAGE_END', messageId: 'm_done' },
      {
        type: 'RUN_FINISHED',
        runId: `r${argTurns.length + 1}`,
        threadId: 't',
        finishReason: 'stop',
      },
    ],
  ]

  const adapter = {
    kind: 'text',
    name: 'mock',
    model: 'test-model',
    '~types': {},
    chatStream: (opts: (typeof calls)[number]) => {
      calls.push(opts)
      const chunks = turns[calls.length - 1] ?? []
      return (async function* () {
        for (const c of chunks) yield { timestamp: Date.now(), ...c }
      })()
    },
    structuredOutput: async () => ({ data: {}, rawText: '{}' }),
  }

  return {
    adapter: adapter as unknown as Parameters<typeof chat>[0]['adapter'],
    calls,
  }
}

async function runTurns(
  argTurns: Array<unknown>,
  options?: A2uiAdapterOptions,
) {
  const { adapter, calls } = mockAdapter(...argTurns)
  const uiAdapter = a2ui(options)
  const stream = chat({
    adapter,
    threadId: 't',
    messages: [{ role: 'user', content: 'show ui' }],
    middleware: [genUI({ adapter: uiAdapter })],
  }) as AsyncIterable<StreamChunk>

  const processor = new StreamProcessor()
  for await (const chunk of stream) processor.processChunk(chunk)
  return {
    messages: processor.getMessages() as Array<UIMessage>,
    calls,
    uiAdapter,
  }
}

function toolAnswer(
  calls: Array<{ messages: Array<{ role: string; content: unknown }> }>,
  turnIndex = 1,
) {
  const tool = calls[turnIndex]?.messages.find((m) => m.role === 'tool')
  return JSON.parse(String(tool?.content))
}

const FLIGHT_CREATE = {
  messages: [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'flight',
        catalogId: basicCatalog.catalogId,
        sendDataModel: true,
        metadata: { extensions: { custom_ext: { v: 1 } } },
        dataModel: {
          origin: 'PDX',
          destination: 'SFO',
          form: { name: 'Ada', email: 'ada@example.com' },
        },
        components: [
          {
            id: 'root',
            component: 'Column',
            children: ['title', 'route', 'book'],
          },
          { id: 'title', component: 'Text', text: 'Flight Details' },
          { id: 'route', component: 'Text', text: { '@path': '/destination' } },
          {
            id: 'book',
            component: 'Button',
            child: 'book_label',
            variant: 'primary',
            action: { event: { name: 'book_flight' } },
          },
          { id: 'book_label', component: 'Text', text: 'Book' },
        ],
      },
    },
  ],
}

describe('@tanstack/ai-a2ui first-class adapter', () => {
  it('streams native A2UI 1.0 activities and reconstructs compliant surfaces', async () => {
    const { messages, calls, uiAdapter } = await runTurns([FLIGHT_CREATE])

    expect(calls[0]?.tools.map((t) => t.name)).toContain('render_ui')
    expect(JSON.stringify(calls[0]?.systemPrompts)).toContain('A2UI 1.0')
    expect(toolAnswer(calls)).toMatchObject({ status: 'rendered', applied: 1 })

    const activity = messages.find((m) => m.role === 'activity')
    expect(activity?.parts[0]).toMatchObject({
      type: 'activity',
      activityType: 'a2ui-surface',
    })

    const surfaces = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surfaces).toHaveLength(1)
    expect(surfaces[0]).toMatchObject({
      id: 'flight',
      extra: {
        surfaceId: 'flight',
        version: '1.0',
        catalogId: basicCatalog.catalogId,
        sendDataModel: true,
        metadata: { extensions: { custom_ext: { v: 1 } } },
        dataModel: {
          origin: 'PDX',
          destination: 'SFO',
          form: { name: 'Ada', email: 'ada@example.com' },
        },
      },
    })
    expect(surfaces[0]?.extra.components.map((c) => c.id)).toEqual([
      'root',
      'title',
      'route',
      'book',
      'book_label',
    ])
    expect(surfaces[0]?.extra.operations).toHaveLength(1)
    expect(surfaces[0]?.document).toHaveLength(1)
  })

  it('renders A2UI 1.0 Text variant h1', async () => {
    const heading = {
      messages: [
        {
          version: '1.0',
          createSurface: {
            surfaceId: 'heading',
            components: [
              { id: 'root', component: 'Text', text: 'Title', variant: 'h1' },
            ],
          },
        },
      ],
    }

    const { messages, calls, uiAdapter } = await runTurns([heading])
    expect(toolAnswer(calls)).toMatchObject({ status: 'rendered', applied: 1 })
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surface?.extra.components[0]).toMatchObject({
      id: 'root',
      component: 'Text',
      variant: 'h1',
    })
  })

  it('returns a ready envelope whose document is the ordered A2UI messages', async () => {
    const create = {
      version: '1.0',
      createSurface: {
        surfaceId: 'hotel',
        components: [
          { id: 'root', component: 'Text', text: { '@path': '/name' } },
        ],
      },
    }
    const update = {
      version: '1.0',
      updateDataModel: { surfaceId: 'hotel', path: '/name', value: 'Ritz' },
    }

    const { messages, uiAdapter } = await runTurns([
      { messages: [create] },
      { messages: [update] },
    ])
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })

    expect(surface).toMatchObject({
      id: 'hotel',
      status: 'ready',
      issues: [],
      document: [create, update],
      extra: {
        surfaceId: 'hotel',
        version: '1.0',
        dataModel: { name: 'Ritz' },
      },
    })
    // The folded snapshot stays available as `extra.document`.
    expect(surface?.extra.document).toHaveLength(1)
  })

  it('preserves catalogId, sendDataModel, metadata, sibling keys, and null deletions across turns', async () => {
    const patchTurn = {
      messages: [
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'flight',
            path: '/form/email',
            value: 'grace@example.com',
          },
        },
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'flight',
            path: '/origin',
            value: null,
          },
        },
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'flight',
            path: '/destination/name',
            value: null,
          },
        },
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'flight',
            path: '/missing/key',
            value: null,
          },
        },
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'flight',
            components: [
              { id: 'title', component: 'Text', text: 'Updated Flight' },
            ],
          },
        },
      ],
    }

    const { messages, uiAdapter } = await runTurns([FLIGHT_CREATE, patchTurn])
    const surfaces = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surfaces).toHaveLength(1)
    const surface = surfaces[0]!.extra
    expect(surface.catalogId).toBe(basicCatalog.catalogId)
    expect(surface.sendDataModel).toBe(true)
    expect(surface.metadata).toEqual({ extensions: { custom_ext: { v: 1 } } })
    expect(surface.dataModel).toEqual({
      destination: 'SFO',
      form: { name: 'Ada', email: 'grace@example.com' },
    })
    expect('origin' in (surface.dataModel ?? {})).toBe(false)
    expect(surface.components.find((c) => c.id === 'title')?.text).toBe(
      'Updated Flight',
    )
    // Exact ordered operations preserved for stateful renderers
    expect(surface.operations).toHaveLength(6)
  })

  it('replaces root data model when path is "/" or omitted', async () => {
    const replaceTurn = {
      messages: [
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'flight',
            value: { only: 'new' },
          },
        },
      ],
    }

    const { messages, uiAdapter } = await runTurns([FLIGHT_CREATE, replaceTurn])
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surface?.extra.dataModel).toEqual({ only: 'new' })
  })

  it('removes surfaces on deleteSurface and supports multi-surface batches', async () => {
    const secondAndDelete = {
      messages: [
        {
          version: '1.0',
          deleteSurface: { surfaceId: 'flight' },
        },
        {
          version: '1.0',
          createSurface: {
            surfaceId: 'hotel',
            components: [{ id: 'root', component: 'Text', text: 'Hotel' }],
          },
        },
      ],
    }

    const { messages, uiAdapter } = await runTurns([
      FLIGHT_CREATE,
      secondAndDelete,
    ])
    const surfaces = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surfaces).toHaveLength(1)
    expect(surfaces[0]?.id).toBe('hotel')
  })

  it('retains callRendererFunction messages on the surface', async () => {
    const withCall = {
      messages: [
        {
          version: '1.0',
          callRendererFunction: {
            surfaceId: 'flight',
            functionCallId: 'fn-1',
            callFunction: {
              '@call': 'openUrl',
              catalogId: basicCatalog.catalogId,
              args: { url: 'https://tanstack.com' },
            },
          },
        },
      ],
    }

    const { messages, uiAdapter } = await runTurns([FLIGHT_CREATE, withCall])
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surface?.extra.calls).toHaveLength(1)
    expect(surface?.extra.calls[0]?.callRendererFunction.functionCallId).toBe(
      'fn-1',
    )
  })

  it('reports invalid A2UI payloads back to the model without emitting broken activities', async () => {
    const bad = {
      messages: [
        {
          version: '1.0',
          createSurface: {
            surfaceId: 'bad',
            components: [
              { id: 'root', component: 'Text', text: 'x', variant: 'h9' },
            ],
          },
        },
      ],
    }

    const { messages, calls, uiAdapter } = await runTurns([bad])
    const answer = toolAnswer(calls)
    expect(answer.error ?? answer.issues).toBeDefined()
    expect(genUiSurfaces({ adapter: uiAdapter, messages })).toHaveLength(0)
  })

  it('supports A2UI v0.9 natively when configured', async () => {
    const v09Payload = {
      operations: [
        {
          version: 'v0.9',
          createSurface: { surfaceId: 'dash', catalogId: 'basic', root: 'col' },
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'dash',
            components: [
              { id: 'col', component: 'Column', children: ['m1'] },
              { id: 'm1', component: 'Metric', label: 'MRR', value: '$12k' },
            ],
          },
        },
      ],
    }

    const { messages, uiAdapter } = await runTurns([v09Payload], {
      version: 'v0.9',
    })
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surface).toMatchObject({
      id: 'dash',
      extra: { surfaceId: 'dash', version: 'v0.9', root: 'col' },
    })
    expect(surface?.extra.components).toHaveLength(2)
  })

  it('accepts A2UI v0.9 Tabs with tabItems', async () => {
    const v09Tabs = {
      operations: [
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 'tabs',
            catalogId: 'basic',
            root: 'tabs',
          },
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'tabs',
            components: [
              {
                id: 'tabs',
                component: 'Tabs',
                tabItems: [
                  { title: 'One', child: 'p1' },
                  { title: 'Two', child: 'p2' },
                ],
              },
              { id: 'p1', component: 'Text', text: 'panel one' },
              { id: 'p2', component: 'Text', text: 'panel two' },
            ],
          },
        },
      ],
    }

    const { messages, calls, uiAdapter } = await runTurns([v09Tabs], {
      version: 'v0.9',
    })
    expect(toolAnswer(calls)).toMatchObject({ status: 'rendered' })
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(
      surface?.extra.components.find((c) => c.id === 'tabs')?.tabItems,
    ).toEqual([
      { title: 'One', child: 'p1' },
      { title: 'Two', child: 'p2' },
    ])
  })

  it('renders a v0.9 Slider that uses maxValue', async () => {
    const v09Slider = {
      operations: [
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 'slider',
            catalogId: 'basic',
            root: 'slider',
          },
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'slider',
            components: [
              {
                id: 'slider',
                component: 'Slider',
                value: { path: '/volume' },
                minValue: 0,
                maxValue: 100,
              },
            ],
          },
        },
      ],
    }

    const { messages, calls, uiAdapter } = await runTurns([v09Slider], {
      version: 'v0.9',
    })
    expect(toolAnswer(calls)).toMatchObject({ status: 'rendered' })
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surface?.extra.components[0]).toMatchObject({
      id: 'slider',
      component: 'Slider',
      maxValue: 100,
    })
  })

  it('renders a v0.9 Button with variant secondary', async () => {
    const v09Button = {
      operations: [
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 'btn',
            catalogId: 'basic',
            root: 'btn',
          },
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'btn',
            components: [
              {
                id: 'btn',
                component: 'Button',
                child: 'label',
                variant: 'secondary',
                action: { event: { name: 'go' } },
              },
              { id: 'label', component: 'Text', text: 'Go' },
            ],
          },
        },
      ],
    }

    const { messages, calls, uiAdapter } = await runTurns([v09Button], {
      version: 'v0.9',
    })
    expect(toolAnswer(calls)).toMatchObject({ status: 'rendered' })
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surface?.extra.components.find((c) => c.id === 'btn')?.variant).toBe(
      'secondary',
    )
  })

  it('renders a v0.9 Button with variant danger and no action', async () => {
    const v09Danger = {
      operations: [
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 'btn',
            catalogId: 'basic',
            root: 'btn',
          },
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'btn',
            components: [
              {
                id: 'btn',
                component: 'Button',
                child: 'label',
                variant: 'danger',
              },
              { id: 'label', component: 'Text', text: 'Delete' },
            ],
          },
        },
      ],
    }

    const { messages, calls, uiAdapter } = await runTurns([v09Danger], {
      version: 'v0.9',
    })
    expect(toolAnswer(calls)).toMatchObject({ status: 'rendered' })
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surface?.extra.components.find((c) => c.id === 'btn')).toMatchObject(
      {
        id: 'btn',
        component: 'Button',
        variant: 'danger',
      },
    )
  })

  it('renders v0.9 TextField, CheckBox, and Slider without value', async () => {
    const v09Inputs = {
      operations: [
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 'form',
            catalogId: 'basic',
            root: 'col',
          },
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'form',
            components: [
              {
                id: 'col',
                component: 'Column',
                children: ['name', 'agree', 'volume'],
              },
              { id: 'name', component: 'TextField', label: 'Name' },
              { id: 'agree', component: 'CheckBox', label: 'Agree' },
              { id: 'volume', component: 'Slider', minValue: 0, maxValue: 10 },
            ],
          },
        },
      ],
    }

    const { messages, calls, uiAdapter } = await runTurns([v09Inputs], {
      version: 'v0.9',
    })
    expect(toolAnswer(calls)).toMatchObject({ status: 'rendered' })
    const [surface] = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surface?.extra.components.map((c) => c.id)).toEqual([
      'col',
      'name',
      'agree',
      'volume',
    ])
  })

  it('formats outbound A2UI 1.0 action messages', () => {
    const msg = a2uiActionMessage({
      name: 'book_flight',
      surfaceId: 'flight',
      sourceComponentId: 'book',
      context: { destination: 'SFO' },
      timestamp: '2026-12-09T00:00:00.000Z',
    })
    expect(msg).toEqual({
      version: '1.0',
      action: {
        name: 'book_flight',
        surfaceId: 'flight',
        sourceComponentId: 'book',
        timestamp: '2026-12-09T00:00:00.000Z',
        context: { destination: 'SFO' },
      },
    })
  })
})

describe('A2UI data paths', () => {
  it.each([
    { path: '/city/name', model: { city: 'Rome' } },
    { path: '/missing/key', model: {} },
    { path: '/a/b', model: { a: null } },
    { path: '/items/3/name', model: { items: ['a'] } },
    { path: '/items/0/name', model: { items: ['a'] } },
    { path: '/items/-/name', model: { items: ['a'] } },
  ])(
    'leaves the model unchanged when deleting absent $path',
    ({ path, model }) => {
      expect(applyA2uiDataUpdate(model, path, null)).toStrictEqual(model)
    },
  )

  it('deletes an existing nested key and keeps its siblings', () => {
    const model = { items: [{ name: 'a', keep: 1 }] }
    expect(applyA2uiDataUpdate(model, '/items/0/name', null)).toEqual({
      items: [{ keep: 1 }],
    })
  })

  it('creates missing parents when setting a nested value', () => {
    expect(applyA2uiDataUpdate({}, '/missing/key', 'v')).toEqual({
      missing: { key: 'v' },
    })
  })

  const unsafePaths = [
    '/__proto__/polluted',
    '/constructor/prototype/polluted',
    '/form/__proto__/polluted',
  ]

  it.each(unsafePaths)(
    'applyA2uiDataUpdate ignores %s and leaves Object.prototype alone',
    (path) => {
      const result = applyA2uiDataUpdate({ form: { name: 'Ada' } }, path, 'yes')

      expect(result).toEqual({ form: { name: 'Ada' } })
      expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    },
  )

  it.each(unsafePaths)('validateA2uiMessages rejects %s', (path) => {
    const result = validateA2uiMessages({
      messages: [
        {
          version: '1.0',
          updateDataModel: { surfaceId: 's1', path, value: 'yes' },
        },
      ],
    })

    expect(result.issues.map((i) => i.code)).toEqual(['VALIDATION_FAILED'])
  })

  it('reports an error status when a transcript holds an unsafe data path', () => {
    const messages = [
      {
        parts: [
          {
            type: 'activity',
            activityType: A2UI_ACTIVITY_TYPE,
            content: {
              a2ui_operations: [
                {
                  version: '1.0',
                  createSurface: {
                    surfaceId: 's1',
                    catalogId: basicCatalog.catalogId,
                    components: [{ id: 'root', component: 'Column' }],
                  },
                },
                {
                  version: '1.0',
                  updateDataModel: {
                    surfaceId: 's1',
                    path: '/__proto__/polluted',
                    value: 'yes',
                  },
                },
              ],
            },
          },
        ],
      },
    ]

    const [surface] = genUiSurfaces({ adapter: a2ui(), messages })

    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(surface?.status).toBe('error')
    expect(surface?.document).toBeDefined()
    expect(surface?.issues).toEqual([
      {
        code: 'VALIDATION_FAILED',
        message:
          'Ignored updateDataModel with unsafe path "/__proto__/polluted".',
        path: ['updateDataModel', 'path'],
        severity: 'error',
      },
    ])
  })
})
