import { describe, expect, it, vi } from 'vitest'
import { EventType, chat, defineAgent, uiMessagesToWire } from '@tanstack/ai'
import type {
  AnyTextAdapter,
  ChatMiddleware,
  DefinedAgent,
  ModelMessage,
  StreamChunk,
  SubagentPart,
  UIMessage,
} from '@tanstack/ai'
import {
  defineMessageStore,
  memoryPersistence,
  reconstructChat,
  withPersistence,
} from '../src'
import { createSubagentRunRecorder } from '../src/subagent-runs'
import type { MessageStore, SessionIndexStore } from '../src'

const t = 1

/** A model that plays one script per call. */
function scriptedAdapter(scripts: Array<Array<StreamChunk>>) {
  let call = 0
  return {
    kind: 'text',
    name: 'scripted',
    model: 'test-model',
    '~types': {
      providerOptions: undefined,
      inputModalities: undefined,
      messageMetadataByModality: undefined,
      toolCapabilities: undefined,
      toolCallMetadata: undefined,
      systemPromptMetadata: undefined,
    },
    chatStream: () => {
      const script = scripts[call++]
      if (!script) throw new Error('no script for this model call')
      return (async function* () {
        await Promise.resolve()
        yield* script
      })()
    },
    structuredOutput: async () => ({ data: {}, rawText: '{}' }),
  } satisfies AnyTextAdapter
}

/** A child that thinks, asks approval to delete a file, then reports. */
function cleaner(
  execute: (input: unknown) => unknown,
  { needsApproval = true } = {},
) {
  const model = scriptedAdapter([
    [
      { type: EventType.RUN_STARTED, runId: 'c1', threadId: 'c', timestamp: t },
      { type: EventType.REASONING_START, messageId: 'r1', timestamp: t },
      {
        type: EventType.REASONING_MESSAGE_START,
        messageId: 'r1',
        role: 'reasoning',
        timestamp: t,
      },
      {
        type: EventType.REASONING_MESSAGE_CONTENT,
        messageId: 'r1',
        delta: 'Delete a first',
        timestamp: t,
      },
      { type: EventType.REASONING_MESSAGE_END, messageId: 'r1', timestamp: t },
      { type: EventType.REASONING_END, messageId: 'r1', timestamp: t },
      {
        type: EventType.TOOL_CALL_START,
        toolCallId: 'call_c',
        toolCallName: 'deleteFile',
        timestamp: t,
      },
      {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'call_c',
        delta: '{"path":"a"}',
        timestamp: t,
      },
      {
        type: EventType.RUN_FINISHED,
        runId: 'c1',
        threadId: 'c',
        finishReason: 'tool_calls',
        timestamp: t,
      },
    ],
    [
      { type: EventType.RUN_STARTED, runId: 'c2', threadId: 'c', timestamp: t },
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId: 'done',
        role: 'assistant',
        timestamp: t,
      },
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'done',
        delta: 'Deleted a',
        timestamp: t,
      },
      { type: EventType.TEXT_MESSAGE_END, messageId: 'done', timestamp: t },
      {
        type: EventType.RUN_FINISHED,
        runId: 'c2',
        threadId: 'c',
        finishReason: 'stop',
        timestamp: t,
      },
    ],
  ])
  return defineAgent({
    name: 'cleaner',
    description: 'Deletes files',
    run: (ctx) =>
      chat({
        adapter: model,
        messages: ctx.messages,
        threadId: ctx.threadId,
        runId: ctx.runId,
        parentRunId: ctx.parentRunId,
        subagentRunId: ctx.subagentRunId,
        resume: ctx.resume,
        tools: [
          {
            name: 'deleteFile',
            description: 'Delete a file',
            needsApproval,
            execute,
          },
        ],
      }),
  })
}

type Desk = {
  messages: Array<UIMessage>
  interrupts: { runId: string; pending: Array<{ id?: unknown }> } | null
}

async function loadDesk(persistence: ReturnType<typeof memoryPersistence>) {
  const response = await reconstructChat(
    persistence,
    new Request('http://local/api/chat?threadId=desk'),
  )
  const body: Desk = await response.json()
  return body
}

function cardOf(messages: ReadonlyArray<UIMessage>): SubagentPart {
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === 'subagent') return part
    }
  }
  throw new Error('no subagent card')
}

async function collect(stream: AsyncIterable<StreamChunk>) {
  const chunks: Array<StreamChunk> = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

/** One text message, start to end. */
function textMessage(
  messageId: string,
  text: string,
  ids: { subagentRunId?: string } = {},
) {
  return [
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId,
      role: 'assistant',
      ...ids,
      timestamp: t,
    },
    {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId,
      delta: text,
      ...ids,
      timestamp: t,
    },
    { type: EventType.TEXT_MESSAGE_END, messageId, ...ids, timestamp: t },
  ] satisfies Array<StreamChunk>
}

/** A child start, as the parent stream carries it. */
function childStarted(
  subagentRunId: string,
  links: { parentToolCallId?: string; parentSubagentRunId?: string },
) {
  return {
    type: EventType.SUBAGENT_STARTED,
    subagentRunId,
    name: 'writer',
    ...links,
    timestamp: t,
  } satisfies StreamChunk
}

/**
 * `store`, where another host runs `write` between the read and the write of
 * the first `times` compare-and-set writes.
 */
function racingSessions(
  store: SessionIndexStore,
  write: () => Promise<void>,
  times: number,
) {
  let raced = 0
  return {
    get: (key) => store.get(key),
    getVersioned: (key) => store.getVersioned(key),
    upsert: (entry) => store.upsert(entry),
    upsertIf: async (input) => {
      if (raced < times) {
        raced += 1
        await write()
      }
      return store.upsertIf(input)
    },
    list: (options) => store.list(options),
    delete: (key) => store.delete(key),
  } satisfies SessionIndexStore
}

/** Feed one parent run's chunks on thread `desk` to a recorder. */
async function feed(
  recorder: ReturnType<typeof createSubagentRunRecorder>,
  runId: string,
  chunks: ReadonlyArray<StreamChunk>,
) {
  for (const chunk of chunks) {
    await recorder.chunk({ threadId: 'desk', runId, chunk })
  }
}

/** A child that writes one note per call and keeps the messages it saw. */
function noteTaker() {
  const seen: Array<ReadonlyArray<UIMessage | ModelMessage>> = []
  const agent = defineAgent({
    name: 'writer',
    description: 'Writes notes',
    run: async function* (ctx) {
      seen.push(ctx.messages)
      yield* textMessage(`note-${seen.length}`, `Note ${seen.length}`)
    },
  })
  return { agent, seen }
}

/** A parent model that calls the `writer` agent tool once, then stops. */
function callingSubagent(toolCallId: string, args: object, name = 'writer') {
  return scriptedAdapter([
    [
      {
        type: EventType.TOOL_CALL_START,
        toolCallId,
        toolCallName: name,
        timestamp: t,
      },
      {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId,
        delta: JSON.stringify(args),
        timestamp: t,
      },
      {
        type: EventType.RUN_FINISHED,
        runId: 'model',
        threadId: 'desk',
        finishReason: 'tool_calls',
        timestamp: t,
      },
    ],
    [
      {
        type: EventType.RUN_FINISHED,
        runId: 'model',
        threadId: 'desk',
        finishReason: 'stop',
        timestamp: t,
      },
    ],
  ])
}

/** One parent turn that calls the `writer` tool. The thread is `desk`. */
function subagentTurn(
  middleware: ChatMiddleware,
  agent: DefinedAgent,
  turn: { runId: string; toolCallId: string; args: object; threadId?: string },
) {
  return collect(
    chat({
      adapter: callingSubagent(turn.toolCallId, turn.args),
      threadId: turn.threadId ?? 'desk',
      runId: turn.runId,
      messages: [{ id: `u-${turn.runId}`, role: 'user', content: 'Notes' }],
      middleware: [middleware],
      subagents: { agents: [agent] },
    }),
  )
}

/** The id of the first child a run started. */
function startedId(chunks: ReadonlyArray<StreamChunk>) {
  const started = chunks.find(
    (chunk) => chunk.type === EventType.SUBAGENT_STARTED,
  )
  if (started?.type !== EventType.SUBAGENT_STARTED) {
    throw new Error('no child started')
  }
  return started.subagentRunId
}

/** The parsed result of one tool call. */
function toolResult(chunks: ReadonlyArray<StreamChunk>, toolCallId: string) {
  const result = chunks.find(
    (chunk) =>
      chunk.type === EventType.TOOL_CALL_RESULT &&
      chunk.toolCallId === toolCallId,
  )
  if (
    result?.type !== EventType.TOOL_CALL_RESULT ||
    typeof result.content !== 'string'
  ) {
    throw new Error(`no text result for ${toolCallId}`)
  }
  return JSON.parse(result.content)
}

describe('persisted subagent cards', () => {
  it('keeps reasoning, tool calls, and interrupts across a reload', async () => {
    const persistence = memoryPersistence()
    const execute = vi.fn().mockReturnValue({ deleted: true })
    const agent = cleaner(execute)
    const router = vi.fn(() => 'cleaner')
    const run = (input: {
      runId: string
      parentRunId?: string
      messages: Array<UIMessage | ModelMessage>
      resume?: Array<{
        interruptId: string
        status: 'resolved'
        payload: unknown
      }>
    }) =>
      collect(
        chat({
          adapter: scriptedAdapter([]),
          threadId: 'desk',
          ...input,
          middleware: [withPersistence(persistence)],
          subagents: { agents: [agent], router },
        }),
      )

    await run({
      runId: 'run-1',
      messages: [{ id: 'u1', role: 'user', content: 'Clean up' }],
    })

    // A reload rebuilds the whole card and the pending approval.
    const suspended = await loadDesk(persistence)
    const card = cardOf(suspended.messages)
    expect(card.subagent).toMatchObject({
      name: 'cleaner',
      status: 'suspended',
      interruptIds: ['approval_call_c'],
    })
    const parts = card.subagent.messages.flatMap((message) => message.parts)
    expect(parts).toContainEqual(
      expect.objectContaining({ type: 'thinking', content: 'Delete a first' }),
    )
    expect(parts).toContainEqual(
      expect.objectContaining({
        type: 'tool-call',
        id: 'call_c',
        state: 'approval-requested',
        approval: { id: 'approval_call_c', needsApproval: true },
      }),
    )
    expect(suspended.interrupts?.pending).toEqual([
      expect.objectContaining({ id: 'approval_call_c' }),
    ])

    // The reloaded client answers the approval.
    const second = await run({
      runId: 'run-2',
      parentRunId: 'run-1',
      messages: JSON.parse(
        JSON.stringify(uiMessagesToWire(suspended.messages)),
      ),
      resume: [
        { interruptId: 'approval_call_c', status: 'resolved', payload: true },
      ],
    })
    expect(second.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      false,
    )
    expect(execute).toHaveBeenCalledWith({ path: 'a' }, expect.anything())
    // The reloaded card kept the router plan, so the router ran only once.
    expect(router).toHaveBeenCalledTimes(1)

    const finished = await loadDesk(persistence)
    expect(finished.interrupts).toBeNull()
    const done = cardOf(finished.messages)
    expect(done.subagent.status).toBe('finished')
    const doneParts = done.subagent.messages.flatMap((message) => message.parts)
    expect(doneParts).toContainEqual(
      expect.objectContaining({ type: 'thinking', content: 'Delete a first' }),
    )
    expect(doneParts).toContainEqual(
      expect.objectContaining({ type: 'tool-result', toolCallId: 'call_c' }),
    )
    expect(doneParts).toContainEqual(
      expect.objectContaining({ type: 'text', content: 'Deleted a' }),
    )
  })
  it('commits a child answer when the parent hands off to main', async () => {
    const persistence = memoryPersistence()
    const execute = vi.fn().mockReturnValue({ deleted: true })
    const agent = cleaner(execute)
    const main = scriptedAdapter([
      [
        {
          type: EventType.RUN_STARTED,
          runId: 'run-2',
          threadId: 'desk',
          timestamp: t,
        },
        {
          type: EventType.TEXT_MESSAGE_START,
          messageId: 'm1',
          role: 'assistant',
          timestamp: t,
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'm1',
          delta: 'All clean.',
          timestamp: t,
        },
        { type: EventType.TEXT_MESSAGE_END, messageId: 'm1', timestamp: t },
        {
          type: EventType.RUN_FINISHED,
          runId: 'run-2',
          threadId: 'desk',
          timestamp: t,
        },
      ],
    ])
    const run = (input: {
      runId: string
      parentRunId?: string
      messages: Array<UIMessage | ModelMessage>
      resume?: Array<{
        interruptId: string
        status: 'resolved'
        payload: unknown
      }>
    }) =>
      collect(
        chat({
          adapter: main,
          threadId: 'desk',
          ...input,
          middleware: [withPersistence(persistence)],
          subagents: {
            agents: [agent],
            router: () => 'cleaner',
            strategy: 'handoff',
          },
        }),
      )

    await run({
      runId: 'run-1',
      messages: [{ id: 'u1', role: 'user', content: 'Clean up' }],
    })
    const suspended = await loadDesk(persistence)
    expect(suspended.interrupts?.pending).toEqual([
      expect.objectContaining({ id: 'approval_call_c' }),
    ])

    const second = await run({
      runId: 'run-2',
      parentRunId: 'run-1',
      messages: JSON.parse(
        JSON.stringify(uiMessagesToWire(suspended.messages)),
      ),
      resume: [
        { interruptId: 'approval_call_c', status: 'resolved', payload: true },
      ],
    })
    expect(second.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      false,
    )
    expect(execute).toHaveBeenCalledWith({ path: 'a' }, expect.anything())

    // The approval is resolved and main's reply is stored once.
    // ponytail: the reloaded card is not rebuilt on this path. Main's
    // persistence merge drops the interrupted run's host row. Open question.
    const finished = await loadDesk(persistence)
    expect(finished.interrupts).toBeNull()
    const texts = finished.messages
      .flatMap((message) => message.parts)
      .flatMap((part) => (part.type === 'text' ? [part.content] : []))
    expect(texts.filter((text) => text.includes('All clean.'))).toHaveLength(1)
  })
  it('keeps the card across a reload when the parent hands off to main', async () => {
    const persistence = memoryPersistence()
    const execute = vi.fn().mockReturnValue({ deleted: true })
    const agent = cleaner(execute, { needsApproval: false })
    const main = scriptedAdapter([
      [
        {
          type: EventType.RUN_STARTED,
          runId: 'run-1',
          threadId: 'desk',
          timestamp: t,
        },
        {
          type: EventType.TEXT_MESSAGE_START,
          messageId: 'm1',
          role: 'assistant',
          timestamp: t,
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'm1',
          delta: 'All clean.',
          timestamp: t,
        },
        { type: EventType.TEXT_MESSAGE_END, messageId: 'm1', timestamp: t },
        {
          type: EventType.RUN_FINISHED,
          runId: 'run-1',
          threadId: 'desk',
          timestamp: t,
        },
      ],
    ])
    const chunks = await collect(
      chat({
        adapter: main,
        threadId: 'desk',
        runId: 'run-1',
        messages: [{ id: 'u1', role: 'user', content: 'Clean up' }],
        middleware: [withPersistence(persistence)],
        subagents: {
          agents: [agent],
          router: () => 'cleaner',
          strategy: 'handoff',
        },
      }),
    )
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      false,
    )
    expect(execute).toHaveBeenCalledWith({ path: 'a' }, expect.anything())

    const desk = await loadDesk(persistence)
    expect(desk.interrupts).toBeNull()
    expect(cardOf(desk.messages).subagent.status).toBe('finished')
    const texts = desk.messages
      .flatMap((message) => message.parts)
      .flatMap((part) => (part.type === 'text' ? [part.content] : []))
    expect(texts.filter((text) => text.includes('All clean.'))).toHaveLength(1)
  })

  it("shows a handoff as one message, the cards on main's answer, as live", async () => {
    const persistence = memoryPersistence()
    const { agent } = noteTaker()
    const main = scriptedAdapter([
      [
        {
          type: EventType.RUN_STARTED,
          runId: 'm',
          threadId: 'desk',
          timestamp: t,
        },
        ...textMessage('m1', 'All noted.'),
        {
          type: EventType.RUN_FINISHED,
          runId: 'm',
          threadId: 'desk',
          finishReason: 'stop',
          timestamp: t,
        },
      ],
    ])
    await collect(
      chat({
        adapter: main,
        threadId: 'desk',
        runId: 'run-1',
        messages: [{ id: 'u1', role: 'user', content: 'Notes' }],
        middleware: [withPersistence(persistence)],
        subagents: {
          agents: [agent],
          router: () => 'writer',
          strategy: 'handoff',
        },
      }),
    )

    const desk = await loadDesk(persistence)
    expect(
      desk.messages
        .filter((message) => message.role === 'assistant')
        .map((message) => ({
          id: message.id,
          parts: message.parts.map((part) => part.type),
        })),
    ).toEqual([{ id: 'm1', parts: ['subagent', 'text'] }])
  })

  it("pages a handoff as the full load shows it: a page never splits the host row from main's answer", async () => {
    const persistence = memoryPersistence()
    const { agent } = noteTaker()
    const main = scriptedAdapter([
      [
        {
          type: EventType.RUN_STARTED,
          runId: 'm',
          threadId: 'desk',
          timestamp: t,
        },
        ...textMessage('m1', 'All noted.'),
        {
          type: EventType.RUN_FINISHED,
          runId: 'm',
          threadId: 'desk',
          finishReason: 'stop',
          timestamp: t,
        },
      ],
    ])
    await collect(
      chat({
        adapter: main,
        threadId: 'desk',
        runId: 'run-1',
        messages: [{ id: 'u1', role: 'user', content: 'Notes' }],
        middleware: [withPersistence(persistence)],
        subagents: {
          agents: [agent],
          router: () => 'writer',
          strategy: 'handoff',
        },
      }),
    )

    const load = async (query: string) => {
      const response = await reconstructChat(
        persistence,
        new Request(`http://local/api/chat?threadId=desk${query}`),
      )
      const body: Desk & { page?: { cursor?: string } } = await response.json()
      return body
    }
    const shape = (messages: Array<UIMessage>) =>
      messages.map((message) => ({
        id: message.id,
        parts: message.parts.map((part) => part.type),
      }))
    // The newest page holds one message: main's answer, whose host row is
    // the stored row just before it.
    const newest = await load('&limit=1')
    const cursor = newest.page?.cursor ?? ''
    const older = await load(`&limit=5&before=${encodeURIComponent(cursor)}`)
    const full = await load('')

    expect(shape([...older.messages, ...newest.messages])).toEqual(
      shape(full.messages),
    )
    expect(shape(full.messages)).toEqual([
      { id: 'u1', parts: ['text'] },
      { id: 'm1', parts: ['subagent', 'text'] },
    ])

    // A paging store returns the host row and main's answer, with older rows
    // left: the page keeps the store's cursor, also though the window takes
    // the host row with the answer.
    const store = persistence.stores.messages
    const rows = await store.loadThread('desk')
    persistence.stores.messages = defineMessageStore({
      loadThread(threadId, options) {
        if (options?.limit === undefined) return store.loadThread(threadId)
        return Promise.resolve({
          messages: rows.slice(-2),
          truncated: true as const,
          cursor: 'store-cursor',
        })
      },
      saveThread(threadId, messages) {
        return store.saveThread(threadId, messages)
      },
    } as MessageStore)
    const paged = await load('&limit=1')
    expect(shape(paged.messages)).toEqual([
      { id: 'm1', parts: ['subagent', 'text'] },
    ])
    expect(paged.page).toEqual({ truncated: true, cursor: 'store-cursor' })
  })

  it("shows a routed run's host message as live: the cards, without the folded text or its mark", async () => {
    const persistence = memoryPersistence()
    const { agent } = noteTaker()
    await collect(
      chat({
        adapter: scriptedAdapter([]),
        threadId: 'desk',
        runId: 'run-1',
        messages: [{ id: 'u1', role: 'user', content: 'Notes' }],
        middleware: [withPersistence(persistence)],
        subagents: { agents: [agent], router: () => 'writer' },
      }),
    )

    const desk = await loadDesk(persistence)
    const host = desk.messages.find(
      (message) => message.id === 'assistant:run-1',
    )
    expect(host?.parts.map((part) => part.type)).toEqual(['subagent'])
    // The mark (metadata.tanstack.subagentText) is for the model, as the
    // text it marks. The live chat has neither.
    expect(host?.metadata?.tanstack).not.toHaveProperty('subagentText')
  })

  it('restores the description and the parent child of a nested card, without stored card data on its messages', async () => {
    const persistence = memoryPersistence()
    const inner = defineAgent({
      name: 'inner',
      description: 'Writes inner notes',
      run: async function* () {
        yield* textMessage('g1', 'Inner note')
      },
    })
    const outer = defineAgent({
      name: 'outer',
      description: 'Routes notes',
      run: (ctx) =>
        chat({
          adapter: scriptedAdapter([]),
          messages: ctx.messages,
          threadId: ctx.threadId,
          runId: ctx.runId,
          parentRunId: ctx.parentRunId,
          subagentRunId: ctx.subagentRunId,
          resume: ctx.resume,
          subagents: { agents: [inner], router: () => 'inner' },
        }),
    })
    await collect(
      chat({
        adapter: scriptedAdapter([]),
        threadId: 'desk',
        runId: 'run-1',
        messages: [{ id: 'u1', role: 'user', content: 'Notes' }],
        middleware: [withPersistence(persistence)],
        subagents: { agents: [outer], router: () => 'outer' },
      }),
    )

    const card = cardOf((await loadDesk(persistence)).messages)
    expect(card.subagent).toMatchObject({
      name: 'outer',
      description: 'Routes notes',
    })
    const nested = cardOf(card.subagent.messages)
    expect(nested.subagent).toMatchObject({
      name: 'inner',
      description: 'Writes inner notes',
      parentSubagentRunId: card.subagent.id,
    })
    for (const message of [
      ...card.subagent.messages,
      ...nested.subagent.messages,
    ]) {
      expect(message.metadata?.['tanstack:subagentChild']).toBeUndefined()
      expect(message.metadata?.tanstack?.subagent).toBeUndefined()
    }
  })
})

describe('persisted cards of agent tool calls', () => {
  it('puts the cards before the tool results, in start order', async () => {
    const persistence = memoryPersistence()
    const writer = (name: string) =>
      defineAgent({
        name,
        description: `Writes as ${name}`,
        run: async function* () {
          yield* textMessage(`${name}-note`, `Note of ${name}`)
        },
      })
    const call = (toolCallId: string, name: string) =>
      [
        {
          type: EventType.TOOL_CALL_START,
          toolCallId,
          toolCallName: name,
          parentMessageId: 'calls',
          timestamp: t,
        },
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId,
          delta: '{"prompt":"Go"}',
          timestamp: t,
        },
        { type: EventType.TOOL_CALL_END, toolCallId, timestamp: t },
      ] satisfies Array<StreamChunk>
    const finish = (finishReason: 'tool_calls' | 'stop') =>
      ({
        type: EventType.RUN_FINISHED,
        runId: 'model',
        threadId: 'desk',
        finishReason,
        timestamp: t,
      }) satisfies StreamChunk
    const chunks = await collect(
      chat({
        adapter: scriptedAdapter([
          [
            ...call('call_a', 'first'),
            ...call('call_b', 'second'),
            finish('tool_calls'),
          ],
          [finish('stop')],
        ]),
        threadId: 'desk',
        runId: 'run-1',
        messages: [{ id: 'u1', role: 'user', content: 'Notes' }],
        middleware: [withPersistence(persistence)],
        subagents: { agents: [writer('first'), writer('second')] },
      }),
    )
    const startOrder = chunks.flatMap((chunk) =>
      chunk.type === EventType.SUBAGENT_STARTED ? [chunk.name] : [],
    )

    const calls = (await loadDesk(persistence)).messages.find(
      (message) => message.id === 'calls',
    )
    expect(calls?.parts.map((part) => part.type)).toEqual([
      'tool-call',
      'tool-call',
      'subagent',
      'subagent',
      'tool-result',
      'tool-result',
    ])
    expect(
      calls?.parts.flatMap((part) =>
        part.type === 'subagent' ? [part.subagent.name] : [],
      ),
    ).toEqual(startOrder)
  })
})

describe('subagent run recorder', () => {
  it('keeps each thread child text in that thread', async () => {
    const { stores } = memoryPersistence()
    if (!stores.messages) throw new Error('memory store has messages')
    // One recorder, as one withPersistence instance serves many requests.
    const recorder = createSubagentRunRecorder({
      messages: stores.messages,
      ...(stores.runs ? { runs: stores.runs } : {}),
      intervalMs: 0,
    })
    const runs = [
      { threadId: 't1', runId: 'r1', text: 'first thread notes' },
      { threadId: 't2', runId: 'r2', text: 'second thread notes' },
    ]
    for (const { threadId, runId } of runs) {
      await recorder.start({
        threadId,
        runId,
        messages: [{ id: `u-${runId}`, role: 'user', content: 'hi' }],
      })
      await recorder.chunk({
        threadId,
        runId,
        chunk: {
          type: EventType.SUBAGENT_STARTED,
          subagentRunId: `s-${runId}`,
          name: 'writer',
          timestamp: t,
        },
      })
    }
    // Both runs stream at the same time.
    for (const { threadId, runId, text } of runs) {
      await recorder.chunk({
        threadId,
        runId,
        chunk: {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: `m-${runId}`,
          delta: text,
          subagentRunId: `s-${runId}`,
          timestamp: t,
        },
      })
    }

    const first = JSON.stringify(await stores.messages.loadThread('t1'))
    const second = JSON.stringify(await stores.messages.loadThread('t2'))
    expect(first).toContain('first thread notes')
    expect(first).not.toContain('second thread notes')
    expect(second).toContain('second thread notes')
    expect(second).not.toContain('first thread notes')
  })

  /**
   * Start one child, end it with this error, end the parent run (`abort`
   * with `runError`), and reload the chat.
   */
  async function settleChild(
    error: { message: string; code?: string },
    end: 'finish' | 'abort',
    runError?: Error,
  ) {
    const persistence = memoryPersistence()
    const { messages, runs } = persistence.stores
    if (!messages || !runs) throw new Error('memory store has messages')
    const recorder = createSubagentRunRecorder({
      messages,
      runs,
      intervalMs: 0,
    })
    const base = { threadId: 'desk', runId: 'parent-run' }
    await recorder.start({
      ...base,
      messages: [{ role: 'user', content: 'Research this' }],
    })
    await recorder.chunk({
      ...base,
      chunk: {
        type: EventType.SUBAGENT_STARTED,
        subagentRunId: 'child-run',
        name: 'researcher',
        timestamp: t,
      },
    })
    await recorder.chunk({
      ...base,
      chunk: {
        type: EventType.SUBAGENT_ERROR,
        subagentRunId: 'child-run',
        ...error,
        timestamp: t,
      },
    })
    await (end === 'finish'
      ? recorder.finish(base)
      : recorder.abort({ ...base, error: runError }))
    return (await loadDesk(persistence)).messages
  }

  /** The tanstack metadata of the parent run's host row after a reload. */
  const hostTanstack = (messages: ReadonlyArray<UIMessage>) =>
    messages.find((message) => message.id === 'assistant:parent-run')?.metadata
      ?.tanstack

  it('keeps the error of a stopped child after a reload', async () => {
    const child = cardOf(
      await settleChild({ message: 'Stopped' }, 'abort'),
    ).subagent
    expect(child.status).toBe('error')
    expect(child.error).toEqual({ message: 'Stopped' })
  })

  it('marks the host row of a run that a failed child ends', async () => {
    const messages = await settleChild(
      { message: 'Provider failed' },
      'abort',
      new Error('Provider failed'),
    )
    expect(hostTanstack(messages)).toEqual({
      runId: 'parent-run',
      stopReason: 'error',
    })
  })

  it('leaves the host row of a stopped run unmarked', async () => {
    const stopped = Object.assign(new Error('Aborted'), { name: 'AbortError' })
    const messages = await settleChild({ message: 'Stopped' }, 'abort', stopped)
    expect(hostTanstack(messages)).toEqual({ runId: 'parent-run' })
  })

  it('keeps the error code of a failed child after a reload', async () => {
    const child = cardOf(
      await settleChild(
        { message: 'Provider failed', code: 'provider_error' },
        'finish',
      ),
    ).subagent
    expect(child.status).toBe('error')
    expect(child.error).toEqual({
      message: 'Provider failed',
      code: 'provider_error',
    })
  })

  it('gives a nested child to the child that started it', async () => {
    const { stores } = memoryPersistence()
    const recorder = createSubagentRunRecorder({
      messages: stores.messages,
      sessions: stores.sessions,
      intervalMs: 0,
    })
    await feed(recorder, 'run-1', [
      childStarted('outer', { parentToolCallId: 'call_1' }),
      childStarted('inner', {
        parentSubagentRunId: 'outer',
        parentToolCallId: 'call_n',
      }),
      ...textMessage('m1', 'Inner notes', { subagentRunId: 'inner' }),
    ])

    expect(
      await stores.sessions.get({ threadId: 'subagent:inner' }),
    ).toMatchObject({
      parentThreadId: 'subagent:outer',
      parentToolCallId: 'call_n',
    })
    // The outer child's chat can continue it. The top thread cannot.
    const fromOuter = { threadId: 'desk:writer', subagentRunId: 'outer' }
    expect((await recorder.loadChild('inner', fromOuter))?.messages).toEqual([
      expect.objectContaining({ role: 'assistant', content: 'Inner notes' }),
    ])
    expect(
      await recorder.loadChild('inner', { threadId: 'desk' }),
    ).toBeUndefined()
  })

  it('writes each child in the tenant of the recorder, with no members', async () => {
    const { stores } = memoryPersistence()
    await stores.sessions.upsert({
      tenantId: 'org-1',
      threadId: 'desk',
      members: [{ userId: 'alice', role: 'owner' }],
      createdAt: t,
      updatedAt: t,
    })
    const recorder = createSubagentRunRecorder({
      messages: stores.messages,
      sessions: stores.sessions,
      tenantId: 'org-1',
      intervalMs: 0,
    })
    await feed(recorder, 'run-1', [
      childStarted('outer', { parentToolCallId: 'call_1' }),
      childStarted('inner', {
        parentSubagentRunId: 'outer',
        parentToolCallId: 'call_n',
      }),
    ])

    const children = await Promise.all(
      ['subagent:outer', 'subagent:inner'].map((threadId) =>
        stores.sessions.get({ tenantId: 'org-1', threadId }),
      ),
    )
    // No members: access to a child goes through its top-level thread.
    const child = { tenantId: 'org-1', members: [] }
    expect(children).toEqual([
      expect.objectContaining(child),
      expect.objectContaining(child),
    ])
    // Nothing went to the default tenant.
    expect(await stores.sessions.list()).toEqual({ entries: [] })
  })

  it('keeps a change that another host makes to a child entry while it writes', async () => {
    const { stores } = memoryPersistence()
    const named = {
      threadId: 'subagent:child',
      members: [],
      title: 'Named elsewhere',
      createdAt: 5,
      updatedAt: 5,
    }
    const recorder = createSubagentRunRecorder({
      messages: stores.messages,
      sessions: racingSessions(
        stores.sessions,
        () => stores.sessions.upsert(named),
        1,
      ),
      intervalMs: 0,
    })

    await feed(recorder, 'run-1', [
      childStarted('child', { parentToolCallId: 'call_1' }),
    ])

    expect(await stores.sessions.get({ threadId: 'subagent:child' })).toEqual({
      ...named,
      parentThreadId: 'desk',
      parentToolCallId: 'call_1',
      updatedAt: expect.any(Number),
    })
  })

  it('warns and goes on when another host changes a child entry on every try', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { stores } = memoryPersistence()
      let writes = 0
      const elsewhere = () =>
        stores.sessions.upsert({
          threadId: 'subagent:child',
          members: [],
          createdAt: 5,
          updatedAt: (writes += 1),
        })
      const recorder = createSubagentRunRecorder({
        messages: stores.messages,
        sessions: racingSessions(stores.sessions, elsewhere, 5),
        intervalMs: 0,
      })

      await feed(recorder, 'run-1', [
        childStarted('child', { parentToolCallId: 'call_1' }),
      ])

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('changed on another host 5 times'),
      )
      // The recorder wrote nothing over the other host's entry.
      expect(await stores.sessions.get({ threadId: 'subagent:child' })).toEqual(
        {
          threadId: 'subagent:child',
          members: [],
          createdAt: 5,
          updatedAt: 5,
        },
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('loads a waiting continued child without the messages of the call it waits in', async () => {
    const { stores } = memoryPersistence()
    const recorder = createSubagentRunRecorder({
      messages: stores.messages,
      runs: stores.runs,
      intervalMs: 0,
    })
    const waiting = {
      type: EventType.SUBAGENT_FINISHED,
      subagentRunId: 'child',
      outcome: { type: 'suspended', interruptIds: ['approval'] },
      timestamp: t,
    } satisfies StreamChunk
    const old = [{ role: 'assistant', content: 'Old notes' }]
    await feed(recorder, 'run-1', [
      childStarted('child', { parentToolCallId: 'call_1' }),
      ...textMessage('m1', 'Old notes', { subagentRunId: 'child' }),
      {
        type: EventType.SUBAGENT_FINISHED,
        subagentRunId: 'child',
        timestamp: t,
      },
    ])

    // run-2 continues the child. It writes, then waits for an approval. The
    // resume brings those newer messages itself.
    await feed(recorder, 'run-2', [
      childStarted('child', { parentToolCallId: 'call_2' }),
      ...textMessage('m2', 'Delete a?', { subagentRunId: 'child' }),
      waiting,
    ])
    const desk = { threadId: 'desk' }
    const loaded = await recorder.loadChild('child', desk)
    expect(loaded?.messages).toMatchObject(old)
    // A resume reads the call that waits from the store.
    expect(loaded?.pending).toMatchObject([
      { role: 'assistant', content: 'Delete a?' },
    ])

    // run-3 resumes that call, and the child waits again.
    await feed(recorder, 'run-3', [
      childStarted('child', { parentToolCallId: 'call_2' }),
      ...textMessage('m3', 'Delete b?', { subagentRunId: 'child' }),
      waiting,
    ])
    const again = await recorder.loadChild('child', desk)
    expect(again?.messages).toMatchObject(old)
    expect(again?.pending?.map((message) => message.content)).toEqual([
      'Delete a?',
      'Delete b?',
    ])
  })

  it('starts a loaded child with the task of its first call, and names its agent', async () => {
    const { stores } = memoryPersistence()
    const recorder = createSubagentRunRecorder({
      messages: stores.messages,
      intervalMs: 0,
    })
    await feed(recorder, 'run-1', [
      {
        type: EventType.TOOL_CALL_START,
        toolCallId: 'call_1',
        toolCallName: 'writer',
        timestamp: t,
      },
      {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'call_1',
        delta: '{"topic":"tides"}',
        timestamp: t,
      },
      // Core puts the checked input of an agent with inputSchema on the card.
      {
        ...childStarted('child', { parentToolCallId: 'call_1' }),
        metadata: { tanstack: { subagentInput: { topic: 'tides' } } },
      },
      ...textMessage('m1', 'Tide notes', { subagentRunId: 'child' }),
    ])

    const loaded = await recorder.loadChild('child', { threadId: 'desk' })
    expect(loaded?.messages).toMatchObject([
      { role: 'user', content: '{"topic":"tides"}' },
      { role: 'assistant', content: 'Tide notes' },
    ])
    // Only this agent can continue the child.
    expect(loaded?.agent).toBe('writer')
  })

  it('stores the input of an agent whose schema has a prompt field as JSON', async () => {
    const { stores } = memoryPersistence()
    const recorder = createSubagentRunRecorder({
      messages: stores.messages,
      intervalMs: 0,
    })
    await feed(recorder, 'run-1', [
      {
        type: EventType.TOOL_CALL_START,
        toolCallId: 'call_1',
        toolCallName: 'writer',
        timestamp: t,
      },
      {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'call_1',
        delta: '{"prompt":"a cat"}',
        timestamp: t,
      },
      {
        ...childStarted('child', { parentToolCallId: 'call_1' }),
        metadata: { tanstack: { subagentInput: { prompt: 'a cat' } } },
      },
      ...textMessage('m1', 'Cat image', { subagentRunId: 'child' }),
    ])

    const loaded = await recorder.loadChild('child', { threadId: 'desk' })
    // The child got `ctx.input`, not a user message with the text.
    expect(loaded?.messages[0]).toMatchObject({
      role: 'user',
      content: '{"prompt":"a cat"}',
    })
  })

  it('keeps stored messages when a suspended child has no base', async () => {
    const { stores } = memoryPersistence()
    await stores.messages.saveThread('subagent:child', [
      {
        id: 'm1',
        role: 'assistant',
        content: 'Old notes',
        metadata: {
          tanstack: { subagent: { name: 'writer', status: 'suspended' } },
          'tanstack:subagentChild': {
            parentThreadId: 'desk',
            prompt: 'Take notes',
          },
        },
      },
    ])
    const recorder = createSubagentRunRecorder({
      messages: stores.messages,
      intervalMs: 0,
    })
    await feed(recorder, 'run-2', [
      childStarted('child', { parentToolCallId: 'call_2' }),
      ...textMessage('m2', 'More notes', { subagentRunId: 'child' }),
      {
        type: EventType.SUBAGENT_FINISHED,
        subagentRunId: 'child',
        outcome: { type: 'suspended', interruptIds: ['approval'] },
        timestamp: t,
      },
    ])

    const loaded = await recorder.loadChild('child', { threadId: 'desk' })
    expect(loaded?.messages.map((message) => message.content)).toContain(
      'Old notes',
    )
  })

  it('loads nothing for an unknown child', async () => {
    const { stores } = memoryPersistence()
    const recorder = createSubagentRunRecorder({ messages: stores.messages })

    expect(
      await recorder.loadChild('missing', { threadId: 'desk' }),
    ).toBeUndefined()
  })

  it('does not reopen a completed parent run or child run', async () => {
    const persistence = memoryPersistence()
    const { messages, runs } = persistence.stores
    if (!messages || !runs) throw new Error('memory store has messages')
    await runs.createOrResume({
      runId: 'parent-run',
      threadId: 'desk',
      startedAt: 1,
    })
    await runs.update('parent-run', { status: 'completed', finishedAt: 2 })
    await runs.createOrResume({
      runId: 'child-run',
      threadId: 'subagent:child-run',
      startedAt: 1,
      parentRunId: 'parent-run',
      subagentRunId: 'child-run',
      name: 'writer',
    })
    await runs.update('child-run', { status: 'completed', finishedAt: 2 })
    const recorder = createSubagentRunRecorder({
      messages,
      runs,
      intervalMs: 0,
    })
    await recorder.start({
      threadId: 'desk',
      runId: 'parent-run',
      messages: [{ role: 'user', content: 'hi' }],
    })
    await recorder.chunk({
      threadId: 'desk',
      runId: 'parent-run',
      chunk: {
        type: EventType.SUBAGENT_STARTED,
        subagentRunId: 'child-run',
        name: 'writer',
        timestamp: t,
      },
    })
    expect((await runs.get('parent-run'))?.status).toBe('completed')
    expect((await runs.get('child-run'))?.status).toBe('completed')
  })
})

describe('agent tools with persistence', () => {
  it('writes one index entry per child and keeps fields others wrote', async () => {
    const persistence = memoryPersistence()
    const middleware = withPersistence(persistence)
    const sessions = persistence.stores.sessions
    const { agent } = noteTaker()
    const first = await subagentTurn(middleware, agent, {
      runId: 'run-1',
      toolCallId: 'call_1',
      args: { prompt: 'Take notes' },
    })
    const threadId = `subagent:${startedId(first)}`
    const entry = await sessions.get({ threadId })
    expect(entry).toEqual({
      threadId,
      members: [],
      parentThreadId: 'desk',
      parentToolCallId: 'call_1',
      createdAt: expect.any(Number),
      updatedAt: expect.any(Number),
    })
    if (!entry) throw new Error('no index entry')

    // Another writer names the session. A continue keeps the name.
    await sessions.upsert({ ...entry, title: 'Tide notes' })
    await subagentTurn(middleware, agent, {
      runId: 'run-2',
      toolCallId: 'call_2',
      args: { sessionId: startedId(first), prompt: 'More' },
    })
    expect(await sessions.get({ threadId })).toEqual({
      threadId,
      members: [],
      title: 'Tide notes',
      parentThreadId: 'desk',
      parentToolCallId: 'call_2',
      createdAt: entry.createdAt,
      updatedAt: expect.any(Number),
    })
  })

  it('gives a child entry the tenant and harness of its parent entry', async () => {
    const persistence = memoryPersistence()
    const sessions = persistence.stores.sessions
    await sessions.upsert({
      tenantId: 'org-1',
      threadId: 'desk',
      harness: 'notes/desk',
      members: [{ userId: 'alice', role: 'owner' }],
      createdAt: 1,
      updatedAt: 1,
    })
    const { agent } = noteTaker()
    const middleware = withPersistence(persistence, { tenantId: 'org-1' })
    const chunks = await subagentTurn(middleware, agent, {
      runId: 'run-1',
      toolCallId: 'call_1',
      args: { prompt: 'Take notes' },
    })

    const threadId = `subagent:${startedId(chunks)}`
    expect(await sessions.get({ tenantId: 'org-1', threadId })).toMatchObject({
      tenantId: 'org-1',
      harness: 'notes/desk',
      members: [],
    })
  })

  it('continues a stored child by sessionId', async () => {
    const middleware = withPersistence(memoryPersistence())
    const { agent, seen } = noteTaker()
    const first = await subagentTurn(middleware, agent, {
      runId: 'run-1',
      toolCallId: 'call_1',
      args: { prompt: 'Take notes' },
    })
    expect(toolResult(first, 'call_1')).toMatchObject({
      subagentRunId: startedId(first),
    })
    const second = await subagentTurn(middleware, agent, {
      runId: 'run-2',
      toolCallId: 'call_2',
      args: { sessionId: startedId(first), prompt: 'More' },
    })

    expect(startedId(second)).toBe(startedId(first))
    // The child starts from its first task and its stored transcript, then
    // the new prompt. The first message is a user message.
    expect(seen[1]).toMatchObject([
      { role: 'user', content: 'Take notes' },
      { role: 'assistant', content: 'Note 1' },
      { role: 'user', content: 'More' },
    ])

    // A third call also sees the prompt of the second call.
    await subagentTurn(middleware, agent, {
      runId: 'run-3',
      toolCallId: 'call_3',
      args: { sessionId: startedId(first), prompt: 'Again' },
    })
    expect(seen[2]).toMatchObject([
      { role: 'user', content: 'Take notes' },
      { role: 'assistant', content: 'Note 1' },
      { role: 'user', content: 'More' },
      { role: 'assistant', content: 'Note 2' },
      { role: 'user', content: 'Again' },
    ])
  })

  it('resumes a client tool of a child agent tool', async () => {
    const persistence = memoryPersistence()
    const child = scriptedAdapter([
      [
        {
          type: EventType.TOOL_CALL_START,
          toolCallId: 'call_c',
          toolCallName: 'check',
          timestamp: t,
        },
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: 'call_c',
          delta: '{}',
          timestamp: t,
        },
        {
          type: EventType.RUN_FINISHED,
          runId: 'c1',
          threadId: 'c',
          finishReason: 'tool_calls',
          timestamp: t,
        },
      ],
      [
        ...textMessage('child-done', 'Checked'),
        {
          type: EventType.RUN_FINISHED,
          runId: 'c2',
          threadId: 'c',
          finishReason: 'stop',
          timestamp: t,
        },
      ],
    ])
    // `check` is a client tool of the child only. The parent does not have it.
    const agent = defineAgent({
      name: 'writer',
      description: 'Writes notes',
      run: (ctx) =>
        chat({
          adapter: child,
          messages: ctx.messages,
          threadId: ctx.threadId,
          runId: ctx.runId,
          parentRunId: ctx.parentRunId,
          subagentRunId: ctx.subagentRunId,
          resume: ctx.resume,
          tools: [{ name: 'check', description: 'Check on the client' }],
        }),
    })
    const parent = callingSubagent('call_p', { prompt: 'Check' })
    const run = (input: {
      runId: string
      parentRunId?: string
      messages: Array<UIMessage | ModelMessage>
      resume?: Array<{
        interruptId: string
        status: 'resolved'
        payload: unknown
      }>
    }) =>
      collect(
        chat({
          adapter: parent,
          threadId: 'desk',
          ...input,
          middleware: [withPersistence(persistence)],
          subagents: { agents: [agent] },
        }),
      )

    await run({
      runId: 'run-1',
      messages: [{ id: 'u1', role: 'user', content: 'Check' }],
    })
    const suspended = await loadDesk(persistence)
    const [pending] = suspended.interrupts?.pending ?? []
    if (typeof pending?.id !== 'string') throw new Error('no pending interrupt')

    const second = await run({
      runId: 'run-2',
      parentRunId: 'run-1',
      messages: JSON.parse(
        JSON.stringify(uiMessagesToWire(suspended.messages)),
      ),
      resume: [{ interruptId: pending.id, status: 'resolved', payload: {} }],
    })

    expect(second.find((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      undefined,
    )
    expect(cardOf((await loadDesk(persistence)).messages).subagent.status).toBe(
      'finished',
    )
    expect((await loadDesk(persistence)).interrupts).toBeNull()
  })

  /** A `cleaner` agent tool call that waits for approval to delete `a`. */
  async function waitingCleaner() {
    const persistence = memoryPersistence()
    const execute = vi.fn().mockReturnValue({ deleted: true })
    const agent = cleaner(execute)
    const parent = callingSubagent('call_p', { prompt: 'Clean' }, 'cleaner')
    const run = (input: {
      runId: string
      parentRunId?: string
      messages: Array<UIMessage | ModelMessage>
      resume?: Array<{ interruptId: string; status: 'resolved'; payload: true }>
    }) =>
      collect(
        chat({
          adapter: parent,
          threadId: 'desk',
          ...input,
          middleware: [withPersistence(persistence)],
          subagents: { agents: [agent] },
        }),
      )
    await run({
      runId: 'run-1',
      messages: [{ id: 'u1', role: 'user', content: 'Clean' }],
    })
    const wire = JSON.stringify(
      uiMessagesToWire((await loadDesk(persistence)).messages),
    )
    const resume = (messages: string) =>
      run({
        runId: 'run-2',
        parentRunId: 'run-1',
        messages: JSON.parse(messages),
        resume: [
          { interruptId: 'approval_call_c', status: 'resolved', payload: true },
        ],
      })
    return { persistence, execute, wire, resume }
  }

  it('resumes a child from its stored tool call, not from the card', async () => {
    const { persistence, execute, wire, resume } = await waitingCleaner()
    // The client changes the call that waits for approval.
    const forged = wire
      .replaceAll(String.raw`\"path\":\"a\"`, String.raw`\"path\":\"/\"`)
      .replaceAll('"path":"a"', '"path":"/"')
    expect(forged).not.toBe(wire)

    const second = await resume(forged)

    expect(second.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      false,
    )
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith({ path: 'a' }, expect.anything())
    expect((await loadDesk(persistence)).interrupts).toBeNull()
  })

  it('rejects a resume whose cards do not claim the stored child interrupts', async () => {
    const { persistence, execute, wire, resume } = await waitingCleaner()
    // The card no longer says that the child waits on the approval.
    const forged = wire.replaceAll('"approval_call_c"', '"other"')
    expect(forged).not.toBe(wire)

    const second = await resume(forged)

    expect(second.find((chunk) => chunk.type === EventType.RUN_ERROR)).toEqual(
      expect.objectContaining({
        message: expect.stringContaining('do not match'),
      }),
    )
    expect(execute).not.toHaveBeenCalled()
    expect((await loadDesk(persistence)).interrupts?.pending).toHaveLength(1)
  })

  /**
   * A `researcher` agent tool call whose own `cleaner` agent tool call waits
   * for approval to delete `a`.
   */
  async function waitingNestedCleaner() {
    const persistence = memoryPersistence()
    const execute = vi.fn().mockReturnValue({ deleted: true })
    const inner = cleaner(execute)
    const researcherModel = callingSubagent(
      'call_r',
      { prompt: 'Clean' },
      'cleaner',
    )
    const researcher = defineAgent({
      name: 'researcher',
      description: 'Researches, then cleans',
      run: (ctx) =>
        chat({
          adapter: researcherModel,
          messages: ctx.messages,
          threadId: ctx.threadId,
          runId: ctx.runId,
          parentRunId: ctx.parentRunId,
          subagentRunId: ctx.subagentRunId,
          resume: ctx.resume,
          subagents: { agents: [inner] },
        }),
    })
    const parent = callingSubagent(
      'call_p',
      { prompt: 'Research' },
      'researcher',
    )
    const run = (input: {
      runId: string
      parentRunId?: string
      messages: Array<UIMessage | ModelMessage>
      resume?: Array<{ interruptId: string; status: 'resolved'; payload: true }>
    }) =>
      collect(
        chat({
          adapter: parent,
          threadId: 'desk',
          ...input,
          middleware: [withPersistence(persistence)],
          subagents: { agents: [researcher] },
        }),
      )
    await run({
      runId: 'run-1',
      messages: [{ id: 'u1', role: 'user', content: 'Research' }],
    })
    const messages = (await loadDesk(persistence)).messages
    const outer = cardOf(messages).subagent
    const nested = cardOf(outer.messages).subagent
    expect(nested).toMatchObject({ name: 'cleaner', status: 'suspended' })
    const wire = JSON.stringify(uiMessagesToWire(messages))
    const resume = (body: string | Array<UIMessage>) =>
      run({
        runId: 'run-2',
        parentRunId: 'run-1',
        messages: typeof body === 'string' ? JSON.parse(body) : body,
        resume: [
          { interruptId: 'approval_call_c', status: 'resolved', payload: true },
        ],
      })
    return { persistence, execute, wire, resume, messages, nested }
  }

  it('resumes a nested child from its stored tool call', async () => {
    const { persistence, execute, wire, resume } = await waitingNestedCleaner()

    const second = await resume(wire)

    expect(second.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      false,
    )
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith({ path: 'a' }, expect.anything())
    expect((await loadDesk(persistence)).interrupts).toBeNull()
  })

  it('resumes a nested child from its stored tool call, not from the card', async () => {
    const { execute, wire, resume } = await waitingNestedCleaner()
    // The client changes the nested call that waits for approval.
    const forged = wire
      .replaceAll(String.raw`\"path\":\"a\"`, String.raw`\"path\":\"/\"`)
      .replaceAll('"path":"a"', '"path":"/"')
    expect(forged).not.toBe(wire)

    await resume(forged)

    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith({ path: 'a' }, expect.anything())
  })

  it('does not resume a nested card that names a child of another parent', async () => {
    const { execute, resume, messages, nested } = await waitingNestedCleaner()
    // The nested card names the outer child, which the lead started.
    const forged = structuredClone(messages)
    const outer = cardOf(forged).subagent
    cardOf(outer.messages).subagent.id = outer.id
    expect(nested.id).not.toBe(outer.id)

    const second = await resume(forged)

    const result = second.find(
      (chunk) => chunk.type === EventType.TOOL_CALL_RESULT,
    )
    expect(result).toMatchObject({ toolCallId: 'call_p' })
    expect(JSON.parse(String(result?.content))).toEqual({
      error: `Subagent run "${outer.id}" is not waiting in this thread.`,
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('does not continue a child of another thread', async () => {
    const middleware = withPersistence(memoryPersistence())
    const { agent, seen } = noteTaker()
    const first = await subagentTurn(middleware, agent, {
      runId: 'run-1',
      toolCallId: 'call_1',
      args: { prompt: 'Take notes' },
    })
    const id = startedId(first)
    const other = await subagentTurn(middleware, agent, {
      threadId: 'other',
      runId: 'run-2',
      toolCallId: 'call_2',
      args: { sessionId: id, prompt: 'Show me' },
    })

    expect(toolResult(other, 'call_2')).toEqual({
      error: `Unknown sessionId "${id}".`,
    })
    expect(seen).toHaveLength(1)
  })
})
