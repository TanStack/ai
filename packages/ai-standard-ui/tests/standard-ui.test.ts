import { describe, expect, it } from 'vitest'
import { a2ui as standardA2ui } from '@standard_ui/a2ui'
import { StreamProcessor, chat, genUI } from '@tanstack/ai'
import { genUiSurfaces } from '@tanstack/ai-client'
import { standardUI } from '../src/index'
import type { StreamChunk, UIMessage } from '@tanstack/ai'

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

async function runTurns(...argTurns: Array<unknown>) {
  const { adapter, calls } = mockAdapter(...argTurns)
  const uiAdapter = standardUI({ adapter: standardA2ui })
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

/**
 * One `chat()` request per argument, like a user turn each. Each request gets
 * the transcript so far, activity rows included, as `useChat({ genUi })`
 * sends them.
 */
async function runRequests(...requests: Array<unknown>) {
  const uiAdapter = standardUI({ adapter: standardA2ui })
  let messages: Array<UIMessage> = []
  for (const [index, args] of requests.entries()) {
    const { adapter } = mockAdapter(args)
    const processor = new StreamProcessor({ initialMessages: messages })
    const stream = chat({
      adapter,
      threadId: 't',
      messages: [
        ...messages,
        {
          id: `user-${index}`,
          role: 'user',
          parts: [{ type: 'text', content: `turn ${index}` }],
        },
      ],
      middleware: [genUI({ adapter: uiAdapter })],
    }) as AsyncIterable<StreamChunk>
    for await (const chunk of stream) processor.processChunk(chunk)
    messages = processor.getMessages() as Array<UIMessage>
  }
  return { messages, uiAdapter }
}

function toolAnswer(
  calls: Array<{ messages: Array<{ role: string; content: unknown }> }>,
) {
  const tool = calls[1]?.messages.find((m) => m.role === 'tool')
  return JSON.parse(String(tool?.content))
}

const FORM_CREATE = {
  messages: [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'signup',
        catalogId:
          'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
        dataModel: {
          form: { name: 'Ada', email: 'ada@example.com' },
        },
        components: [
          { id: 'root', component: 'Column', children: ['name', 'email'] },
          {
            id: 'name',
            component: 'TextField',
            label: 'Name',
            value: { '@path': '/form/name' },
          },
          {
            id: 'email',
            component: 'TextField',
            label: 'Email',
            value: { '@path': '/form/email' },
          },
        ],
      },
    },
  ],
}

describe('@tanstack/ai-standard-ui adapter', () => {
  it('carries Standard UI activity events and converts back to the client adapter', async () => {
    const { messages, calls, uiAdapter } = await runTurns(FORM_CREATE)

    expect(calls[0]?.tools.map((t) => t.name)).toContain('render_ui')
    expect(JSON.stringify(calls[0]?.systemPrompts)).toContain('A2UI 1.0')
    expect(toolAnswer(calls)).toMatchObject({ status: 'rendered' })

    const activity = messages.find((m) => m.role === 'activity')
    expect(activity?.parts[0]).toMatchObject({
      type: 'activity',
      activityType: 'standard-ui',
    })

    const surfaces = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surfaces).toHaveLength(1)
    expect(surfaces[0]?.id).toBe('signup')
    expect(surfaces[0]?.status).toBe('ready')
    expect(surfaces[0]?.issues).toEqual([])
    expect(surfaces[0]?.extra.surface.status).toBe('ready')
    expect(surfaces[0]?.document?.[0]).toMatchObject({
      version: '1.0',
      createSurface: {
        surfaceId: 'signup',
        catalogId:
          'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
      },
    })
  })

  it('deep-merges nested data patches and preserves catalogId across turns', async () => {
    const patchEmail = {
      messages: [
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'signup',
            path: '/form/email',
            value: 'grace@example.com',
          },
        },
      ],
    }

    const { messages, uiAdapter } = await runTurns(FORM_CREATE, patchEmail)
    const surfaces = genUiSurfaces({ adapter: uiAdapter, messages })
    expect(surfaces).toHaveLength(1)

    const create = (surfaces[0]?.document?.[0] as { createSurface?: any })
      ?.createSurface
    expect(create?.catalogId).toBe(
      'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
    )
    expect(create?.dataModel).toEqual({
      form: { name: 'Ada', email: 'grace@example.com' },
    })
    expect(create?.components).toHaveLength(3)
  })

  it.each([
    [
      'replaces the object at the path',
      { path: '/form', value: { name: 'Grace' } },
      { form: { name: 'Grace' } },
    ],
    [
      'sets one key and keeps its siblings',
      { path: '/form/name', value: 'Grace' },
      { form: { name: 'Grace', email: 'ada@example.com' } },
    ],
  ])('a later turn %s', async (_name, update, expected) => {
    const nextTurn = {
      messages: [
        {
          version: '1.0',
          updateDataModel: { surfaceId: 'signup', ...update },
        },
      ],
    }

    const { messages, uiAdapter } = await runRequests(FORM_CREATE, nextTurn)
    const surfaces = genUiSurfaces({ adapter: uiAdapter, messages })
    const create = (surfaces[0]?.document?.[0] as { createSurface?: any })
      ?.createSurface

    expect(surfaces.map((s) => s.id)).toEqual(['signup'])
    expect(surfaces[0]?.status).toBe('ready')
    expect(create?.dataModel).toEqual(expected)
  })

  it('drops a data key when a null update removes it', async () => {
    const dropEmail = {
      messages: [
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'signup',
            path: '/form/email',
            value: null,
          },
        },
      ],
    }

    const { messages, uiAdapter } = await runTurns(FORM_CREATE, dropEmail)
    const surfaces = genUiSurfaces({ adapter: uiAdapter, messages })
    const create = (surfaces[0]?.document?.[0] as { createSurface?: any })
      ?.createSurface
    expect('email' in (create?.dataModel?.form ?? {})).toBe(false)
  })

  it('uses empty live data even when the merged document still has keys', () => {
    const messages = [
      {
        role: 'activity',
        parts: [
          {
            type: 'activity',
            activityType: 'standard-ui',
            content: {
              standardUI: '0.1',
              surfaceId: 'signup',
              status: 'ready',
              document: {
                root: 'root',
                components: {
                  root: { type: 'Text', props: { text: 'Hi' } },
                },
                data: {
                  form: { name: 'Ada', email: 'ada@example.com' },
                },
              },
              data: {},
            },
          },
        ],
      },
    ]
    const [surface] = genUiSurfaces({
      adapter: standardUI(),
      messages,
    })
    expect(surface?.extra.surface.data).toEqual({})
    expect(surface?.extra.surface.document).toMatchObject({
      data: {
        form: { name: 'Ada', email: 'ada@example.com' },
      },
    })
    const document = surface?.document as { data?: unknown } | undefined
    expect(document?.data).toEqual({})
  })

  it('returns core documents when no client adapter is passed', async () => {
    const { messages } = await runTurns(FORM_CREATE)
    const [surface] = genUiSurfaces({
      adapter: standardUI(),
      messages,
    })
    expect(surface?.document).toMatchObject({
      root: 'root',
      components: {
        name: { type: 'TextField', props: { label: 'Name' } },
      },
    })
  })

  it('reports invalid UI to the model and draws no surface', async () => {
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

    const { messages, calls, uiAdapter } = await runTurns(bad)
    expect(toolAnswer(calls).error).toContain('variant')
    // A streamed surface that fails before `surface.create` sends nothing,
    // so the client draws nothing. The model gets the issue.
    expect(genUiSurfaces({ adapter: uiAdapter, messages })).toEqual([])
  })

  it('yields error status when the client adapter cannot convert a ready surface', async () => {
    const { messages, uiAdapter } = await runTurns(FORM_CREATE)
    const failingClient = {
      ...standardA2ui,
      '~standard-ui': {
        ...standardA2ui['~standard-ui'],
        fromCore: () => ({ issues: [{ message: 'cannot convert' }] }),
      },
    }

    expect(genUiSurfaces({ adapter: uiAdapter, messages })[0]?.status).toBe(
      'ready',
    )
    const [surface] = genUiSurfaces({
      adapter: standardUI({ adapter: failingClient }),
      messages,
    })
    expect(surface?.extra.surface.status).toBe('ready')
    expect(surface?.status).toBe('error')
    expect(surface?.document).toBeUndefined()
    expect(surface?.issues).toEqual([
      { code: undefined, message: 'cannot convert' },
    ])
  })
})
