/**
 * End-to-end tests for the generic `acpCompatible` harness adapter.
 *
 * A fake ACP agent (the real `@agentclientprotocol/sdk` agent side, imported by
 * absolute path so it resolves from the sandbox's temp cwd) is spawned inside a
 * real local-process sandbox over stdio, exercising the full path: spawn → ACP
 * `initialize`/`newSession`/`prompt` → `session/update` → AG-UI translation.
 */
import { afterAll, assert, describe, expect, it } from 'vitest'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { localProcessSandbox } from '@tanstack/ai-sandbox-local-process'
import { SandboxCapability } from '@tanstack/ai-sandbox'
import { acpCompatible, acpCompatibleText, buildAcpPrompt } from '../src/index'
import type { AcpSessionUpdate } from '../src/types/acp-types'
import type { InternalLogger } from '@tanstack/ai/adapter-internals'
import type {
  AdapterYieldChunk,
  CapabilityContext,
  ModelMessage,
} from '@tanstack/ai'
import type { SandboxHandle } from '@tanstack/ai-sandbox'

const require = createRequire(import.meta.url)
const SDK_URL = pathToFileURL(require.resolve('@agentclientprotocol/sdk')).href

/**
 * A minimal ACP agent that replies "pong", records the `initialize` and `prompt`
 * params it received, and reports the given protocol version (defaults to the
 * SDK's `PROTOCOL_VERSION`).
 */
function fakeAcpAgent(
  protocolVersionExpr = 'PROTOCOL_VERSION',
  reply = 'pong',
  promptResultExpr = "{ stopReason: 'end_turn' }",
  updates: Array<AcpSessionUpdate> = [],
): string {
  return `
import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(SDK_URL)}
import { Readable, Writable } from 'node:stream'
import { writeFileSync } from 'node:fs'

writeFileSync('acp-argv.txt', process.argv.join(' '))

const input = Readable.toWeb(process.stdin)
const output = Writable.toWeb(process.stdout)
const stream = ndJsonStream(output, input)

agent()
  .onRequest('initialize', ({ params }) => {
    writeFileSync('acp-init.txt', JSON.stringify(params))
    return { protocolVersion: ${protocolVersionExpr}, agentCapabilities: { loadSession: true }, authMethods: [] }
  })
  .onRequest('session/new', () => {
    return { sessionId: 'sess-1' }
  })
  .onRequest('session/load', () => {
    return {}
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    writeFileSync('acp-prompt.txt', JSON.stringify(params))
    for (const update of ${JSON.stringify(updates)}) {
      await client.notify('session/update', { sessionId: params.sessionId, update })
    }
    await client.notify('session/update', {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ${JSON.stringify(reply)} } },
    })
    return ${promptResultExpr}
  })
  .onNotification('session/cancel', () => {})
  .connect(stream)
`
}

const FAKE_ACP_AGENT = fakeAcpAgent()

const baseDir = path.join(os.tmpdir(), `tanstack-ai-acp-test-${Date.now()}`)
// No removeOnDestroy: destroying a sandbox right after killing its agent races
// the OS releasing the dir (EBUSY on Windows). Clean the tree once at the end.
const provider = localProcessSandbox({ baseDir })

afterAll(async () => {
  await fsp.rm(baseDir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  })
})

const noopLogger = {
  request: () => {},
  provider: () => {},
  errors: () => {},
  agentLoop: () => {},
  warnings: () => {},
  debug: () => {},
} as unknown as InternalLogger

function capabilityContextWith(handle: SandboxHandle): CapabilityContext {
  const [, provideSandbox] = SandboxCapability
  const ctx = {
    capabilities: { markProvided: () => {}, has: () => true },
  } as unknown as CapabilityContext
  provideSandbox(ctx, handle)
  return ctx
}

async function collect(
  stream: AsyncIterable<AdapterYieldChunk>,
): Promise<Array<AdapterYieldChunk>> {
  const out: Array<AdapterYieldChunk> = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

function textOf(chunks: Array<AdapterYieldChunk>): string {
  return chunks
    .filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
    .map((c) => (c as { delta?: string }).delta ?? '')
    .join('')
}

describe('buildAcpPrompt', () => {
  const msgs = (
    ...parts: Array<[ModelMessage['role'], string]>
  ): Array<ModelMessage> =>
    parts.map(([role, content]) => ({ role, content }) as ModelMessage)

  it('returns only the trailing user message when resuming a session', () => {
    const built = buildAcpPrompt(
      msgs(['user', 'first'], ['assistant', 'a'], ['user', 'second']),
      'sess-1',
    )
    expect(built).toEqual({ prompt: 'second', resume: 'sess-1' })
  })

  it('flattens prior turns into a transcript preamble for a fresh session', () => {
    const built = buildAcpPrompt(
      msgs(['user', 'first'], ['assistant', 'reply'], ['user', 'second']),
      undefined,
    )
    expect(built.resume).toBeUndefined()
    expect(built.prompt).toBe(
      'Previous conversation:\nUser: first\nAssistant: reply\n\nsecond',
    )
  })

  // `useChat` sends such a turn without a `content` field, not with `null`.
  it('skips an assistant tool-call-only turn that has no content field', () => {
    const toolCallOnly = {
      role: 'assistant',
      toolCalls: [
        {
          id: 't1',
          type: 'function',
          function: { name: 'ls', arguments: '{}' },
        },
      ],
    } as unknown as ModelMessage
    const built = buildAcpPrompt(
      [
        ...msgs(['user', 'first']),
        toolCallOnly,
        ...msgs(['assistant', 'reply'], ['user', 'second']),
      ],
      undefined,
    )
    expect(built.prompt).toBe(
      'Previous conversation:\nUser: first\nAssistant: reply\n\nsecond',
    )
  })

  it('sends just the message when there is no prior context', () => {
    expect(buildAcpPrompt(msgs(['user', 'only']), undefined)).toEqual({
      prompt: 'only',
    })
  })

  it('throws (with the harness name) when the trailing message is not user text', () => {
    expect(() =>
      buildAcpPrompt(msgs(['assistant', 'hi']), undefined, 'pi'),
    ).toThrow(/pi adapter requires a trailing user message/)
  })
})

describe('acpCompatible config validation', () => {
  it('throws when neither command nor openTransport is provided', () => {
    expect(() => acpCompatibleText('m', { name: 'pi' })).toThrow(
      /needs either a "command" or an "openTransport"/,
    )
  })

  it('opts into combined event-source structured output', () => {
    const adapter = acpCompatibleText('pi-fast', {
      name: 'pi',
      command: () => 'node fake-acp-agent.mjs',
    })
    expect(adapter.supportsCombinedToolsAndSchema()).toBe(true)
    expect(adapter.combinedStructuredOutputSource()).toBe('event')
  })
})

describe('acpCompatible in-sandbox adapter (stdio)', () => {
  it('spawns the harness over stdio and streams translated ACP events', async () => {
    const sbx = await provider.create({})
    const diff = [{ type: 'diff', path: '/a.ts', oldText: 'a', newText: 'b' }]
    const agent = fakeAcpAgent(undefined, undefined, undefined, [
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'edit',
        title: 'Edit',
        kind: 'edit',
        status: 'in_progress',
        content: diff,
        rawOutput: null,
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'edit',
        status: 'completed',
      },
    ])
    await sbx.fs.write('/workspace/fake-acp-agent.mjs', agent)

    const pi = acpCompatible({
      name: 'pi',
      command: () => 'node fake-acp-agent.mjs',
    })

    const chunks = await collect(
      pi('pi-fast').chatStream({
        threadId: 'thread-1',
        model: 'pi-fast',
        messages: [{ role: 'user', content: 'say pong' }],
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
      }),
    )

    expect((chunks[0] as { type: string }).type).toBe('RUN_STARTED')
    const result = chunks.find((c) => c.type === 'TOOL_CALL_RESULT')
    expect(result?.toolCallId).toBe('edit')
    assert(typeof result?.content === 'string')
    expect(JSON.parse(result.content)).toEqual(diff)
    expect(textOf(chunks)).toContain('pong')
    expect(chunks.some((c) => c.type === 'RUN_FINISHED')).toBe(true)

    // The session id is surfaced as a `<name>.session-id` CUSTOM event.
    const sessionEvent = chunks.find(
      (c) =>
        c.type === 'CUSTOM' &&
        (c as { name?: string }).name === 'pi.session-id',
    )
    expect((sessionEvent as { value?: { sessionId?: string } }).value).toEqual({
      sessionId: 'sess-1',
    })

    await sbx.destroy()
  })

  it('still auto-generates a runId when none is supplied (non-durable, unchanged behavior)', async () => {
    // This adapter does not journal, so `resolveDurableRunId` is routed
    // through with `durable: false` (see `packages/ai-sandbox/src/durability.ts`
    // and the Phase 3 plan's Task 5) purely so it inherits the enforcement
    // once journaling lands, not to change today's behavior. Assert the
    // fallback still fires: a generated, non-empty `runId` on `RUN_STARTED`.
    const sbx = await provider.create({})
    await sbx.fs.write('/workspace/fake-acp-agent.mjs', FAKE_ACP_AGENT)

    const chunks = await collect(
      acpCompatibleText('pi-fast', {
        name: 'pi',
        command: () => 'node fake-acp-agent.mjs',
      }).chatStream({
        threadId: 'thread-1',
        model: 'pi-fast',
        messages: [{ role: 'user', content: 'say pong' }],
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
      }),
    )

    const runStarted = chunks[0] as { type: string; runId?: string }
    expect(runStarted.type).toBe('RUN_STARTED')
    expect(typeof runStarted.runId).toBe('string')
    expect(runStarted.runId?.length).toBeGreaterThan(0)

    await sbx.destroy()
  })

  it('passes a caller-supplied runId through unchanged', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write('/workspace/fake-acp-agent.mjs', FAKE_ACP_AGENT)

    const chunks = await collect(
      acpCompatibleText('pi-fast', {
        name: 'pi',
        command: () => 'node fake-acp-agent.mjs',
      }).chatStream({
        threadId: 'thread-1',
        model: 'pi-fast',
        runId: 'caller-supplied-run-id',
        messages: [{ role: 'user', content: 'say pong' }],
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
      }),
    )

    const runStarted = chunks[0] as { type: string; runId?: string }
    expect(runStarted.type).toBe('RUN_STARTED')
    expect(runStarted.runId).toBe('caller-supplied-run-id')

    await sbx.destroy()
  })

  it('resumes a session and sends only the trailing user message', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write('/workspace/fake-acp-agent.mjs', FAKE_ACP_AGENT)

    await collect(
      acpCompatibleText('pi-fast', {
        name: 'pi',
        command: () => 'node fake-acp-agent.mjs',
      }).chatStream({
        threadId: 'thread-1',
        model: 'pi-fast',
        messages: [
          { role: 'user', content: 'first question' },
          { role: 'assistant', content: 'first answer' },
          { role: 'user', content: 'follow up' },
        ],
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
        modelOptions: { sessionId: 'sess-1' },
      }),
    )

    const recorded = JSON.parse(
      await sbx.fs.read('/workspace/acp-prompt.txt'),
    ) as { prompt: Array<{ text: string }> }
    const sentText = recorded.prompt.map((part) => part.text).join('')
    expect(sentText).toBe('follow up')
    expect(sentText).not.toContain('Previous conversation')

    await sbx.destroy()
  })

  it('passes declared models and custom modelOptions through to the command', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write('/workspace/fake-acp-agent.mjs', FAKE_ACP_AGENT)

    const pi = acpCompatible({
      name: 'pi',
      models: ['pi-fast', 'pi-pro'],
      modelOptions: {} as { reasoningEffort?: 'low' | 'high' },
      command: ({ model, modelOptions }) =>
        `node fake-acp-agent.mjs --model ${model}` +
        (modelOptions?.reasoningEffort
          ? ` --effort ${modelOptions.reasoningEffort}`
          : ''),
    })

    await collect(
      pi('pi-pro').chatStream({
        threadId: 'thread-1',
        model: 'pi-pro',
        messages: [{ role: 'user', content: 'hi' }],
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
        modelOptions: { reasoningEffort: 'high' },
      }),
    )

    const argv = await sbx.fs.read('/workspace/acp-argv.txt')
    expect(argv).toContain('--model pi-pro')
    expect(argv).toContain('--effort high')

    await sbx.destroy()
  })

  it('sends clientInfo in the initialize handshake', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write('/workspace/fake-acp-agent.mjs', FAKE_ACP_AGENT)

    await collect(
      acpCompatibleText('pi-fast', {
        name: 'pi',
        command: () => 'node fake-acp-agent.mjs',
      }).chatStream({
        threadId: 'thread-1',
        model: 'pi-fast',
        messages: [{ role: 'user', content: 'hi' }],
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
      }),
    )

    const init = JSON.parse(await sbx.fs.read('/workspace/acp-init.txt')) as {
      clientInfo?: { name?: string; version?: string }
      protocolVersion?: number
    }
    expect(init.clientInfo).toMatchObject({ name: '@tanstack/ai-acp' })
    expect(typeof init.clientInfo?.version).toBe('string')
    expect(typeof init.protocolVersion).toBe('number')

    await sbx.destroy()
  })

  it('errors when the agent negotiates an unsupported protocol version', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write(
      '/workspace/fake-acp-agent.mjs',
      fakeAcpAgent('PROTOCOL_VERSION + 1'),
    )

    const chunks = await collect(
      acpCompatibleText('pi-fast', {
        name: 'pi',
        command: () => 'node fake-acp-agent.mjs',
      }).chatStream({
        threadId: 'thread-1',
        model: 'pi-fast',
        messages: [{ role: 'user', content: 'hi' }],
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
      }),
    )

    const error = chunks.find((c) => c.type === 'RUN_ERROR') as {
      message?: string
    }
    expect(error).toBeDefined()
    expect(error.message).toMatch(/protocol version/i)

    await sbx.destroy()
  })

  it('parses the last assistant text as structured output', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write(
      '/workspace/fake-acp-agent.mjs',
      fakeAcpAgent('PROTOCOL_VERSION', '{"ok":true}'),
    )

    const chunks = await collect(
      acpCompatibleText('pi-fast', {
        name: 'pi',
        command: () => 'node fake-acp-agent.mjs',
      }).chatStream({
        threadId: 'thread-1',
        model: 'pi-fast',
        messages: [{ role: 'user', content: 'report' }],
        outputSchema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
        },
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
      }),
    )

    const completeIndex = chunks.findIndex(
      (chunk) =>
        chunk.type === 'CUSTOM' &&
        (chunk as { name?: string }).name === 'structured-output.complete',
    )
    const finishedIndex = chunks.findIndex(
      (chunk) => chunk.type === 'RUN_FINISHED',
    )
    const complete = chunks[completeIndex] as
      | { value?: { object?: unknown } }
      | undefined
    expect(complete?.value?.object).toEqual({ ok: true })
    expect(completeIndex).toBeGreaterThan(-1)
    expect(finishedIndex).toBeGreaterThan(completeIndex)

    const prompt = JSON.parse(
      await sbx.fs.read('/workspace/acp-prompt.txt'),
    ) as { prompt?: Array<{ text?: string }> }
    const promptText = prompt.prompt?.map((part) => part.text ?? '').join('')
    expect(promptText).toMatch(/JSON object/i)

    await sbx.destroy()
  })

  it('emits a parse error when the last assistant text is not JSON', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write('/workspace/fake-acp-agent.mjs', FAKE_ACP_AGENT)

    const chunks = await collect(
      acpCompatibleText('pi-fast', {
        name: 'pi',
        command: () => 'node fake-acp-agent.mjs',
      }).chatStream({
        threadId: 'thread-1',
        model: 'pi-fast',
        messages: [{ role: 'user', content: 'report' }],
        outputSchema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
        },
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
      }),
    )

    const error = chunks.find((chunk) => chunk.type === 'RUN_ERROR') as {
      code?: string
      message?: string
    }
    expect(error?.code).toBe('structured-output-parse-failed')
    expect(error?.message).toMatch(/pong/)

    await sbx.destroy()
  })

  it('puts the turn usage on the parse error and drops RUN_FINISHED', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write(
      '/workspace/fake-acp-agent.mjs',
      fakeAcpAgent(
        'PROTOCOL_VERSION',
        'pong',
        "{ stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 } }",
      ),
    )

    const chunks = await collect(
      acpCompatibleText('pi-fast', {
        name: 'pi',
        command: () => 'node fake-acp-agent.mjs',
      }).chatStream({
        threadId: 'thread-1',
        model: 'pi-fast',
        messages: [{ role: 'user', content: 'report' }],
        outputSchema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
        },
        logger: noopLogger,
        capabilities: capabilityContextWith(sbx),
      }),
    )

    expect(chunks.find((chunk) => chunk.type === 'RUN_ERROR')).toMatchObject({
      code: 'structured-output-parse-failed',
      usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 },
    })
    expect(chunks.some((chunk) => chunk.type === 'RUN_FINISHED')).toBe(false)

    await sbx.destroy()
  })
})
