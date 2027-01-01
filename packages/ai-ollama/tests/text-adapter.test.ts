import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventType, chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import {
  OllamaTextAdapter,
  createOllamaChat,
  ollamaText,
} from '../src/adapters/text'
import { Ollama } from 'ollama'
import type { Mock } from 'vitest'
import type {
  AdapterYieldChunk,
  ContentPartDataSource,
  ContentPartUrlSource,
  StreamChunk,
  Tool,
} from '@tanstack/ai'

const testLogger = resolveDebugOption(false)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let chatMock: Mock<(...args: Array<any>) => any>

vi.mock('ollama', () => {
  class Ollama {
    chat: (...args: Array<unknown>) => unknown
    constructor() {
      this.chat = (...args) => chatMock(...args)
    }
  }
  return { Ollama }
})

async function* asyncIterable<T>(chunks: Array<T>): AsyncIterable<T> {
  for (const c of chunks) yield c
}

/** Like the `ollama` stream, which the adapter aborts when it stops early. */
function abortableIterable<T>(chunks: Array<T>) {
  return Object.assign(asyncIterable(chunks), { abort: vi.fn() })
}

async function collectStream(
  iter: AsyncIterable<AdapterYieldChunk>,
): Promise<Array<AdapterYieldChunk>> {
  const out: Array<AdapterYieldChunk> = []
  for await (const c of iter) out.push(c)
  return out
}

const searchTool: Tool = {
  name: 'search',
  description: 'search the web',
  inputSchema: {
    type: 'object',
    properties: { q: { type: 'string' } },
    required: ['q'],
  },
}

beforeEach(() => {
  chatMock = vi.fn()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('OllamaTextAdapter construction', () => {
  it('createOllamaChat wires kind=text, name=ollama, and the given model', () => {
    const adapter = createOllamaChat('llama3.2')
    expect(adapter.kind).toBe('text')
    expect(adapter.name).toBe('ollama')
    expect(adapter.model).toBe('llama3.2')
  })

  it('createOllamaChat accepts a string host', () => {
    const adapter = createOllamaChat('llama3.2', 'http://remote:11434')
    expect(adapter).toBeInstanceOf(OllamaTextAdapter)
  })

  it('createOllamaChat accepts a config object', () => {
    const adapter = createOllamaChat('llama3.2', {
      host: 'http://remote:11434',
      headers: { Authorization: 'Bearer x' },
    })
    expect(adapter).toBeInstanceOf(OllamaTextAdapter)
  })

  it('ollamaText reads OLLAMA_HOST from env and sends to that host', async () => {
    vi.stubEnv('OLLAMA_HOST', 'http://from-env:11434')
    const adapter = ollamaText('llama3.2')
    expect(adapter.model).toBe('llama3.2')
    const urls: Array<string> = []
    await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
        wrapFetch: () => async (input) => {
          urls.push(String(input))
          return new Response('{"done":true}\n')
        },
      }),
    )
    expect(urls).toEqual(['http://from-env:11434/api/chat'])
  })
})

describe('OllamaTextAdapter.chatStream (content streaming)', () => {
  it('emits RUN_STARTED, a TEXT_MESSAGE lifecycle, and RUN_FINISHED for a plain text reply', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'Hello ' },
          done: false,
        },
        {
          message: { role: 'assistant', content: 'world' },
          done: false,
        },
        {
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    const chunks = await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    const types = chunks.map((c) => c.type)
    expect(types).toContain('RUN_STARTED')
    expect(types).toContain('TEXT_MESSAGE_START')
    expect(types).toContain('TEXT_MESSAGE_CONTENT')
    expect(types).toContain('TEXT_MESSAGE_END')
    expect(types).toContain('RUN_FINISHED')

    const contents = chunks
      .filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
      .map((c) => (c as { delta: string }).delta)
      .join('')
    expect(contents).toContain('Hello')
    expect(contents).toContain('world')
    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
      finishReason: 'stop',
    })
  })

  it('reports finishReason stop when the final chunk has no done_reason', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'Hello' },
          done: true,
        },
      ]),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
      finishReason: 'stop',
    })
  })

  // With tools in the request, Ollama's server holds back text that could be
  // the start of a tool call and flushes it on the final `done: true` chunk
  // (server/routes.go: `res.Message.Content = toolParser.Content()`)
  it('keeps the text a done chunk carries and closes it before RUN_FINISHED', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          model: 'llama3.2',
          message: { role: 'assistant', content: 'Sure, ' },
          done: false,
        },
        {
          model: 'llama3.2',
          message: { role: 'assistant', content: '{not a call}' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [searchTool],
      }),
    )

    const text = chunks
      .filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
      .map((c) => (c as { delta: string }).delta)
      .join('')
    expect(text).toBe('Sure, {not a call}')
    const types: Array<string> = chunks.map((c) => c.type)
    expect(types.lastIndexOf(EventType.TEXT_MESSAGE_CONTENT)).toBeLessThan(
      types.indexOf(EventType.TEXT_MESSAGE_END),
    )
    expect(types.indexOf(EventType.TEXT_MESSAGE_END)).toBeLessThan(
      types.indexOf(EventType.RUN_FINISHED),
    )
  })

  it('starts the text message when the only text arrives on the done chunk', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          model: 'llama3.2',
          message: { role: 'assistant', content: '[1, 2]' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [searchTool],
      }),
    )

    expect(chunks.map((c) => c.type)).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'RUN_FINISHED',
    ])
  })

  it('keeps the reasoning a done chunk carries and closes it', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          model: 'qwen3',
          message: { role: 'assistant', content: '', thinking: 'let me ' },
          done: false,
        },
        {
          model: 'qwen3',
          message: { role: 'assistant', content: '', thinking: 'think' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'qwen3').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'qwen3',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    const reasoning = chunks
      .filter((c) => c.type === 'REASONING_MESSAGE_CONTENT')
      .map((c) => (c as { delta: string }).delta)
      .join('')
    expect(reasoning).toBe('let me think')
    const types: Array<string> = chunks.map((c) => c.type)
    expect(types.indexOf(EventType.REASONING_END)).toBeLessThan(
      types.indexOf(EventType.RUN_FINISHED),
    )
  })

  const streamMessages = async (messages: Array<Record<string, unknown>>) => {
    chatMock.mockResolvedValueOnce(
      asyncIterable(
        messages.map((message, index) => ({
          model: 'qwen3',
          message: { role: 'assistant', content: '', ...message },
          done: index === messages.length - 1,
          done_reason: 'stop',
        })),
      ),
    )
    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'qwen3').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'qwen3',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [searchTool],
      }),
    )
    return chunks
  }

  const streamTypes = async (messages: Array<Record<string, unknown>>) =>
    (await streamMessages(messages)).map((c) => c.type)

  it('opens a new reasoning message for thinking after text', async () => {
    const chunks = await streamMessages([
      { thinking: 'A' },
      { content: 'B' },
      { thinking: 'C' },
      { content: 'D' },
    ])
    const idsOf = (type: EventType) =>
      chunks
        .filter((c) => c.type === type)
        .map((c) => (c as { messageId: string }).messageId)

    const [first, second, ...rest] = idsOf(EventType.REASONING_START)
    expect(rest).toEqual([])
    expect(second).toBeDefined()
    expect(second).not.toBe(first)
    for (const type of [
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
    ])
      expect(idsOf(type)).toEqual([first, second])
  })

  it('sends the thinking before the text of the same chunk', async () => {
    expect(
      await streamTypes([
        { thinking: 'let me ' },
        { thinking: 'think', content: 'Hello' },
        {},
      ]),
    ).toEqual([
      EventType.RUN_STARTED,
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ])
  })

  it('sends the thinking before the tool call of the same chunk', async () => {
    const types = await streamTypes([
      {
        thinking: 'I should search',
        tool_calls: [
          { function: { name: searchTool.name, arguments: { query: 'x' } } },
        ],
      },
      {},
    ])
    expect(types.indexOf(EventType.REASONING_MESSAGE_CONTENT)).toBeGreaterThan(
      -1,
    )
    expect(types.indexOf(EventType.REASONING_MESSAGE_CONTENT)).toBeLessThan(
      types.indexOf(EventType.TOOL_CALL_START),
    )
  })
})

describe('OllamaTextAdapter.chatStream (truncated responses)', () => {
  it('reports finishReason length on RUN_FINISHED when done_reason is length', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          model: 'llama3.2',
          message: { role: 'assistant', content: 'Once upon' },
          done: false,
        },
        {
          model: 'llama3.2',
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'length',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    const chunks = await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    const types = chunks.map((c) => c.type)
    expect(types).toContain('TEXT_MESSAGE_END')
    expect(types).not.toContain('RUN_ERROR')
    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
      finishReason: 'length',
    })
  })

  it('reports finishReason length when a tool call is cut off', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'tc-123',
                function: { name: 'search', arguments: { q: 'cats' } },
              },
            ],
          },
          done: false,
        },
        {
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'length',
        },
      ]),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'find cats' }],
        tools: [searchTool],
      }),
    )

    expect(chunks.map((c) => c.type)).toContain('TOOL_CALL_END')
    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
      finishReason: 'length',
    })
  })

  it('ends with TEXT_MESSAGE_END and RUN_ERROR incomplete-stream when the stream ends without done', async () => {
    chatMock.mockResolvedValueOnce(
      abortableIterable([
        {
          model: 'llama3.2',
          message: { role: 'assistant', content: 'Once upon' },
          done: false,
        },
      ]),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        runId: 'run-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    const types = chunks.map((c) => c.type)
    expect(types).not.toContain(EventType.RUN_FINISHED)
    expect(types.slice(-2)).toEqual([
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_ERROR,
    ])
    expect(chunks.at(-1)).toMatchObject({
      code: 'incomplete-stream',
      message: 'Ollama stream ended before a done chunk',
      runId: 'run-1',
      threadId: 'thread-1',
    })
  })

  it('reports incomplete-stream when the ollama stream throws for a missing done', async () => {
    // `ollama` throws this when the body ends before a chunk with `done: true`.
    async function* cutStream() {
      yield {
        model: 'llama3.2',
        message: { role: 'assistant', content: 'Once upon' },
        done: false,
      }
      throw new Error('Did not receive done or success response in stream.')
    }
    chatMock.mockResolvedValueOnce(
      Object.assign(cutStream(), { abort: vi.fn() }),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    expect(chunks.map((c) => c.type).slice(-2)).toEqual([
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_ERROR,
    ])
    expect(chunks.at(-1)).toMatchObject({ code: 'incomplete-stream' })
  })

  it('keeps other stream errors as they are', async () => {
    async function* failingStream() {
      yield {
        model: 'llama3.2',
        message: { role: 'assistant', content: 'Once upon' },
        done: false,
      }
      throw new Error('model crashed')
    }
    chatMock.mockResolvedValueOnce(
      Object.assign(failingStream(), { abort: vi.fn() }),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    expect(chunks.at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      message: 'model crashed',
    })
    expect(chunks.at(-1)).not.toMatchObject({ code: 'incomplete-stream' })
  })

  const failBeforeFirstChunk = () =>
    chatMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
  const cutAfterFirstChunk = () =>
    chatMock.mockResolvedValueOnce(
      abortableIterable([
        {
          model: 'llama3.2',
          message: { role: 'assistant', content: 'Once upon' },
          done: false,
        },
      ]),
    )

  const cutSecondLoopCall = () => {
    chatMock.mockResolvedValueOnce(
      abortableIterable([
        {
          model: 'llama3.2',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              { function: { name: 'search', arguments: { q: 'cats' } } },
            ],
          },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )
    cutAfterFirstChunk()
  }

  it.each([
    ['on the second call of a tool loop', undefined, cutSecondLoopCall],
    ['on the second call of a tool loop', 'run-1', cutSecondLoopCall],
    ['before the first chunk', undefined, failBeforeFirstChunk],
    ['before the first chunk', 'run-1', failBeforeFirstChunk],
    ['after the first chunk', undefined, cutAfterFirstChunk],
    ['after the first chunk', 'run-1', cutAfterFirstChunk],
  ])(
    'keeps the RUN_ERROR of a stream that fails %s on the run chat() started (run id %s)',
    async (_, runId, fail) => {
      fail()

      const chunks: Array<StreamChunk> = []
      for await (const chunk of chat({
        adapter: new OllamaTextAdapter(new Ollama(), 'llama3.2'),
        threadId: 'thread-1',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ ...searchTool, execute: () => Promise.resolve('found') }],
        debug: false,
        ...(runId && { runId }),
      })) {
        chunks.push(chunk)
      }

      const started = chunks.find((c) => c.type === EventType.RUN_STARTED)
      const failed = chunks.find((c) => c.type === EventType.RUN_ERROR)
      expect(failed).toBeDefined()
      // The public RUN_ERROR keeps its run id under metadata.tanstack. Without
      // one, the client ends the current run.
      const failedRunId = failed?.metadata?.tanstack?.runId
      expect([undefined, started?.runId]).toContain(failedRunId)
      if (runId) expect(failedRunId).toBe(runId)
    },
  )

  it('closes open reasoning before RUN_ERROR when the stream ends without done', async () => {
    chatMock.mockResolvedValueOnce(
      abortableIterable([
        {
          model: 'qwen3',
          message: { role: 'assistant', content: '', thinking: 'Let me' },
          done: false,
        },
      ]),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'qwen3').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'qwen3',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    expect(chunks.map((c) => c.type).slice(-3)).toEqual([
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.RUN_ERROR,
    ])
    expect(chunks.at(-1)).toMatchObject({ code: 'incomplete-stream' })
  })

  it('does not report an aborted request as incomplete-stream', async () => {
    const abortController = new AbortController()
    abortController.abort()
    chatMock.mockResolvedValueOnce(
      abortableIterable([
        {
          model: 'llama3.2',
          message: { role: 'assistant', content: 'Once upon' },
          done: false,
        },
      ]),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
        request: { signal: abortController.signal },
      }),
    )

    expect(chunks.map((c) => c.type)).not.toContain(EventType.RUN_ERROR)
  })
})

describe('OllamaTextAdapter.chatStream (tool calls)', () => {
  it('emits TOOL_CALL lifecycle events when Ollama returns a tool call', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'tc-123',
                function: {
                  name: 'search',
                  arguments: { q: 'cats' },
                },
              },
            ],
          },
          done: false,
        },
        {
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    const chunks = await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'find cats' }],
        tools: [searchTool],
      }),
    )

    const types = chunks.map((c) => c.type)
    expect(types).toContain('TOOL_CALL_START')
    expect(types).toContain('TOOL_CALL_ARGS')
    expect(types).toContain('TOOL_CALL_END')

    const startChunk = chunks.find((c) => c.type === 'TOOL_CALL_START') as
      | { toolCallName: string; toolCallId: string }
      | undefined
    expect(startChunk!.toolCallName).toBe('search')
    expect(startChunk!.toolCallId).toBe('tc-123')
    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
      finishReason: 'tool_calls',
    })
  })

  it('emits parentMessageId on tool-first tool calls matching the assistant message id', async () => {
    // The tool call arrives before any text content. parentMessageId must bind
    // the tool call to the same assistant message id the eventual
    // TEXT_MESSAGE_START uses so the message id stays stable mid-stream (#477).
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'tc-tf',
                function: { name: 'search', arguments: { q: 'cats' } },
              },
            ],
          },
          done: false,
        },
        {
          message: { role: 'assistant', content: 'Found some cats.' },
          done: false,
        },
        {
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    const chunks = await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'find cats' }],
        tools: [searchTool],
      }),
    )

    const textStart = chunks.find((c) => c.type === 'TEXT_MESSAGE_START')
    const toolStart = chunks.find((c) => c.type === 'TOOL_CALL_START')

    expect(textStart?.type).toBe('TEXT_MESSAGE_START')
    expect(toolStart?.type).toBe('TOOL_CALL_START')
    if (
      textStart?.type === 'TEXT_MESSAGE_START' &&
      toolStart?.type === 'TOOL_CALL_START'
    ) {
      expect(toolStart.parentMessageId).toBe(textStart.messageId)
    }
  })

  it('synthesises a tool-call id when Ollama omits one', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                function: { name: 'search', arguments: { q: 'x' } },
              },
            ],
          },
          done: false,
        },
        {
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    const chunks = await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'find' }],
        tools: [searchTool],
      }),
    )
    const startChunk = chunks.find((c) => c.type === 'TOOL_CALL_START') as
      | { toolCallId: string; toolCallName: string }
      | undefined
    expect(startChunk!.toolCallId).toMatch(/^search-\d+-/)
  })

  it('keeps two parallel calls to the same tool apart when Ollama omits ids', async () => {
    // Same millisecond for both calls: the old `name_Date.now()` id collided here
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              { function: { name: 'search', arguments: { q: 'cats' } } },
              { function: { name: 'search', arguments: { q: 'dogs' } } },
            ],
          },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'find cats and dogs' }],
        tools: [searchTool],
      }),
    )

    const startIds = chunks.flatMap((c) =>
      c.type === 'TOOL_CALL_START' ? [c.toolCallId] : [],
    )
    const ends = chunks.flatMap((c) => (c.type === 'TOOL_CALL_END' ? [c] : []))
    expect(new Set(startIds).size).toBe(2)
    expect(ends.map((e) => e.toolCallId)).toEqual(startIds)
    expect(ends.map((e) => e.args)).toEqual(['{"q":"cats"}', '{"q":"dogs"}'])
  })

  async function toolCallEnd(args: unknown) {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 'tc-raw', function: { name: 'search', arguments: args } },
            ],
          },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )
    const chunks = await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'find cats' }],
        tools: [searchTool],
      }),
    )
    return chunks.find((c) => c.type === 'TOOL_CALL_END')
  }

  it('puts the raw argument string on TOOL_CALL_END', async () => {
    const end = await toolCallEnd('{"q": "cats", "n": 1.50}')
    expect(end).toMatchObject({
      toolCallId: 'tc-raw',
      args: '{"q": "cats", "n": 1.50}',
      input: { q: 'cats', n: 1.5 },
    })
  })

  it('puts the serialized object arguments on TOOL_CALL_END', async () => {
    const end = await toolCallEnd({ q: 'cats' })
    expect(end).toMatchObject({ args: '{"q":"cats"}', input: { q: 'cats' } })
  })

  it('sends malformed raw arguments on TOOL_CALL_END without an input', async () => {
    const end = await toolCallEnd('{"a":')
    expect(end).toMatchObject({ toolCallId: 'tc-raw', args: '{"a":' })
    expect(end).not.toHaveProperty('input')
  })

  it('forwards tools to the ollama client in provider format', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [searchTool],
      }),
    )

    expect(chatMock).toHaveBeenCalledOnce()
    const call = chatMock.mock.calls[0]![0] as {
      tools?: Array<{ type: string; function: { name: string } }>
      stream?: boolean
    }
    expect(call.stream).toBe(true)
    expect(call.tools).toHaveLength(1)
    expect(call.tools![0]!.type).toBe('function')
    expect(call.tools![0]!.function.name).toBe('search')
  })

  it('omits the tools field when no tools are provided', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'ok' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )
    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )
    const call = chatMock.mock.calls[0]![0] as { tools?: unknown }
    expect(call.tools).toBeUndefined()
  })
})

describe('OllamaTextAdapter.structuredOutput', () => {
  it('returns parsed JSON and the raw text', async () => {
    chatMock.mockResolvedValueOnce({
      message: { role: 'assistant', content: '{"result":42}' },
    })
    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    const result = await adapter.structuredOutput({
      chatOptions: {
        logger: testLogger,
        messages: [{ role: 'user', content: 'q' }],
      },
      outputSchema: {
        type: 'object',
        properties: { result: { type: 'number' } },
      },
    } as any)
    expect(result.data).toEqual({ result: 42 })
    expect(result.rawText).toBe('{"result":42}')
  })

  it('wraps a JSON parse failure in an informative error', async () => {
    chatMock.mockResolvedValueOnce({
      message: { role: 'assistant', content: 'not json' },
    })
    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await expect(
      adapter.structuredOutput({
        chatOptions: {
          logger: testLogger,
          messages: [{ role: 'user', content: 'q' }],
        },
        outputSchema: { type: 'object', properties: {} },
      } as any),
    ).rejects.toThrow(/Failed to parse structured output/)
  })

  it('reports a length stop as truncation, not a parse failure', async () => {
    chatMock.mockResolvedValueOnce({
      message: { role: 'assistant', content: '{"result":' },
      done_reason: 'length',
    })
    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await expect(
      adapter.structuredOutput({
        chatOptions: {
          logger: testLogger,
          messages: [{ role: 'user', content: 'q' }],
        },
        outputSchema: { type: 'object', properties: {} },
      } as any),
    ).rejects.toThrow(/maximum token limit was reached/)
  })

  it('attaches usage to the errors thrown after a response', async () => {
    for (const reply of [
      { content: '{"result":', done_reason: 'length' },
      { content: 'not json', done_reason: 'stop' },
    ]) {
      chatMock.mockResolvedValueOnce({
        message: { role: 'assistant', content: reply.content },
        done_reason: reply.done_reason,
        prompt_eval_count: 9,
        eval_count: 4,
      })
      const error = await new OllamaTextAdapter(new Ollama(), 'llama3.2')
        .structuredOutput({
          chatOptions: {
            logger: testLogger,
            messages: [{ role: 'user', content: 'q' }],
          },
          outputSchema: { type: 'object', properties: {} },
        } as any)
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(Error)
      expect(error).toMatchObject({
        usage: { promptTokens: 9, completionTokens: 4, totalTokens: 13 },
      })
    }
  })

  it('surfaces upstream errors as structured-output errors', async () => {
    chatMock.mockRejectedValueOnce(new Error('network down'))
    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await expect(
      adapter.structuredOutput({
        chatOptions: {
          logger: testLogger,
          messages: [{ role: 'user', content: 'q' }],
        },
        outputSchema: { type: 'object', properties: {} },
      } as any),
    ).rejects.toThrow(/Structured output generation failed.*network down/)
  })
})

describe('OllamaTextAdapter.chatStream (image sources)', () => {
  const PNG_BASE64 = 'iVBORw0KGgo='
  const PNG_BYTES = Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0))

  function streamWithImage(
    source: ContentPartDataSource | ContentPartUrlSource,
  ) {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'ok' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )
    return collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2-vision').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2-vision',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', content: 'what is this?' },
              { type: 'image', source },
            ],
          },
        ],
      }),
    )
  }

  function sentImages() {
    const call = chatMock.mock.calls[0]![0] as {
      messages: Array<{ images?: Array<Uint8Array> }>
    }
    return call.messages[0]!.images
  }

  it('sends a data source as bytes', async () => {
    await streamWithImage({
      type: 'data',
      value: PNG_BASE64,
      mimeType: 'image/png',
    })
    expect(sentImages()).toEqual([PNG_BYTES])
  })

  it('sends the bytes of a data: URL source', async () => {
    await streamWithImage({
      type: 'url',
      value: `data:image/png;base64,${PNG_BASE64}`,
    })
    expect(sentImages()).toEqual([PNG_BYTES])
  })

  it('percent-decodes a data: URL payload', async () => {
    await streamWithImage({
      type: 'url',
      value: `data:image/png;base64,${PNG_BASE64.replace('=', '%3D')}`,
    })
    expect(sentImages()).toEqual([PNG_BYTES])
  })

  it('ignores a fragment on a data: URL', async () => {
    await streamWithImage({
      type: 'url',
      value: 'data:image/png;base64,YQ==#preview',
    })
    expect(sentImages()).toEqual([Uint8Array.from([0x61])])
  })

  // ollama-js reads an image string from disk when it names an existing file.
  it('never hands the SDK a string that could be a file path', async () => {
    await streamWithImage({
      type: 'url',
      value: 'data:image/png;base64,/etc//passwd',
    })
    expect(sentImages()![0]).toBeInstanceOf(Uint8Array)
  })

  it('rejects an image payload that is not base64', async () => {
    await expect(
      streamWithImage({
        type: 'url',
        value: 'data:image/png;base64,/tmp/probe.txt',
      }),
    ).rejects.toThrow(/not valid base64/)
    expect(chatMock).not.toHaveBeenCalled()
  })

  it('rejects a remote URL source before calling Ollama', async () => {
    const error = await streamWithImage({
      type: 'url',
      value: 'https://example.com/cat.png?token=secret',
    }).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/ollama does not fetch image URLs/)
    expect((error as Error).message).not.toContain('secret')
    expect(chatMock).not.toHaveBeenCalled()
  })

  it('sends the image of a tool result only in images, not in the text', async () => {
    chatMock.mockResolvedValueOnce(asyncIterable([]))
    await collectStream(
      new OllamaTextAdapter(new Ollama(), 'llama3.2-vision').chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2-vision',
        messages: [
          { role: 'user', content: 'Look at the page.' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'get_screenshot', arguments: '{}' },
              },
            ],
          },
          {
            role: 'tool',
            toolCallId: 'call_1',
            content: [
              { type: 'text', content: 'Page screenshot' },
              {
                type: 'image',
                source: {
                  type: 'data',
                  value: PNG_BASE64,
                  mimeType: 'image/png',
                },
              },
            ],
          },
        ],
      }),
    )
    const call = chatMock.mock.calls[0]![0] as { messages: Array<unknown> }
    expect(call.messages[2]).toEqual({
      role: 'tool',
      tool_name: 'get_screenshot',
      content: 'Page screenshot',
      images: [PNG_BYTES],
    })
  })
})

describe('OllamaTextAdapter modelOptions (nested options contract)', () => {
  it('reads sampling params from nested modelOptions.options and forwards them under ChatRequest.options', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'ok' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await collectStream(
      adapter.chatStream({
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
        modelOptions: {
          options: { temperature: 0.2, top_p: 0.6, num_predict: 200 },
        },
        // The nested modelOptions surface is resolved per-model; the test
        // exercises the runtime mapping rather than the per-model type, so a
        // narrow cast keeps the harness model-agnostic.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any),
    )

    const call = chatMock.mock.calls[0]![0] as {
      options?: Record<string, unknown>
    }
    expect(call.options).toMatchObject({
      temperature: 0.2,
      top_p: 0.6,
      num_predict: 200,
    })
  })

  it('does not double-nest options (request.options.options is undefined)', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'ok' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await collectStream(
      adapter.chatStream({
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
        modelOptions: {
          options: { temperature: 0.5 },
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any),
    )

    const call = chatMock.mock.calls[0]![0] as {
      options?: Record<string, unknown>
    }
    expect(call.options).toBeDefined()
    expect((call.options as { options?: unknown }).options).toBeUndefined()
  })

  it('emits an empty options object when no modelOptions are provided', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'ok' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    const call = chatMock.mock.calls[0]![0] as {
      options?: Record<string, unknown>
    }
    expect(call.options).toEqual({})
  })

  it('forwards request-level fields (format, keep_alive) outside of options', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'ok' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await collectStream(
      adapter.chatStream({
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
        modelOptions: {
          options: { temperature: 0.3 },
          keep_alive: '10m',
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any),
    )

    const call = chatMock.mock.calls[0]![0] as {
      options?: Record<string, unknown>
      keep_alive?: unknown
    }
    expect(call.keep_alive).toBe('10m')
    // Request-level fields must not leak into the sampling options bag.
    expect(call.options).toEqual({ temperature: 0.3 })
  })

  it.each([
    ['qwen3:8b', 'high', true],
    ['qwen3:8b', 'off', false],
    ['gpt-oss:20b', 'medium', 'medium'],
    // A model name this package does not list gets the on/off toggle.
    ['my-custom-model', 'high', true],
    // A listed model that does not reason gets no think field.
    ['athene-v2:latest', 'high', undefined],
  ] as const)(
    'maps chat({ reasoning }) on %s at %s to think %s',
    async (model, level, think) => {
      chatMock.mockResolvedValueOnce(
        asyncIterable([
          {
            message: { role: 'assistant', content: 'ok' },
            done: true,
            done_reason: 'stop',
          },
        ]),
      )
      await collectStream(
        new OllamaTextAdapter(new Ollama(), model).chatStream({
          threadId: 'thread-1',
          logger: testLogger,
          model,
          messages: [{ role: 'user', content: 'hi' }],
          reasoning: { level, summary: true },
        }),
      )
      const call = chatMock.mock.calls[0]![0] as { think?: unknown }
      expect(call.think).toBe(think)
    },
  )
})

describe('OllamaTextAdapter system prompts', () => {
  it('prepends mixed string + object-form systemPrompts as a single role:system message and drops foreign metadata', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'ok' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
        systemPrompts: [
          'plain',
          { content: 'object-form' },
          // `metadata` on an Ollama chat is `never` at the type level; the
          // cast models a stale call site reaching the adapter via JS / `as
          // any`. The adapter must still join the content correctly and
          // never leak the foreign field onto the wire.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          { content: 'with-meta', metadata: { cache_control: {} } as any },
        ],
      }),
    )

    expect(chatMock).toHaveBeenCalledTimes(1)
    const [payload] = chatMock.mock.calls[0]!
    const messages = payload.messages as Array<{
      role: string
      content: string
    }>

    // System prompt is the first message and joins all content with '\n'.
    expect(messages[0]).toEqual({
      role: 'system',
      content: 'plain\nobject-form\nwith-meta',
    })
    expect(messages[1]).toMatchObject({ role: 'user' })
    // Foreign metadata never reaches the wire.
    expect(JSON.stringify(payload)).not.toContain('cache_control')
  })

  it('omits the system message entirely when systemPrompts is empty or undefined', async () => {
    chatMock.mockResolvedValueOnce(
      asyncIterable([
        {
          message: { role: 'assistant', content: 'ok' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    )

    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    const [payload] = chatMock.mock.calls[0]!
    const roles = (payload.messages as Array<{ role: string }>).map(
      (m) => m.role,
    )
    expect(roles).not.toContain('system')
  })
})

describe('Ollama adapter error handling', () => {
  it('emits RUN_ERROR on pre-stream client.chat rejection without throwing', async () => {
    chatMock.mockRejectedValueOnce(new Error('connection refused'))
    const adapter = new OllamaTextAdapter(new Ollama(), 'llama3.2')
    const chunks = await collectStream(
      adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'llama3.2',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    expect(chunks).toHaveLength(1)
    expect(chunks[0]?.type).toBe('RUN_ERROR')
    if (chunks[0]?.type === 'RUN_ERROR') {
      expect(chunks[0].message).toBe('connection refused')
      expect(chunks[0].error?.message).toBe('connection refused')
    }
  })
})
