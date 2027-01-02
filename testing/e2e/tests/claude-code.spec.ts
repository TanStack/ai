/**
 * End-to-end tests for the Claude Code harness adapter.
 *
 * The standard e2e matrix mocks providers with aimock via per-test
 * `X-Test-Id` header isolation. Claude Code spawns its bundled runtime as a
 * subprocess, so that isolation can't be injected — this adapter is excluded
 * from the matrix. The first two tests use a fake CLI. Live smoke tests are
 * gated behind CLAUDE_CODE_E2E.
 *
 * Run with:
 *   CLAUDE_CODE_E2E=1 ANTHROPIC_API_KEY=sk-... \
 *     pnpm --filter @tanstack/ai-e2e test:e2e -- --grep "claude-code"
 *
 * (A local `claude login` works in place of ANTHROPIC_API_KEY.)
 */
import { expect, test } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { claudeCodeText } from '@tanstack/ai-claude-code'
import { ChatClient, fetchServerSentEvents } from '@tanstack/ai-client'
import { defineSandbox, fileSkill, withSandbox } from '@tanstack/ai-sandbox'
import { localProcessSandbox } from '@tanstack/ai-sandbox-local-process'
import type {
  StreamChunk,
  ToolCallArgsEvent,
  ToolCallEndEvent,
  ToolCallStartEvent,
} from '@tanstack/ai'

const isToolCallStart = (chunk: StreamChunk): chunk is ToolCallStartEvent =>
  chunk.type === 'TOOL_CALL_START'
const isToolCallArgs = (chunk: StreamChunk): chunk is ToolCallArgsEvent =>
  chunk.type === 'TOOL_CALL_ARGS'
const isToolCallEnd = (chunk: StreamChunk): chunk is ToolCallEndEvent =>
  chunk.type === 'TOOL_CALL_END'

const sandbox = defineSandbox({
  id: 'claude-code-e2e',
  provider: localProcessSandbox(),
  workspace: {
    source: { type: 'none' },
    instructions: 'Claude Code streaming smoke test workspace.',
  },
  lifecycle: { reuse: 'none', snapshot: 'none', destroyOnComplete: true },
  fileEvents: false,
})

const SKILL_MARK = 'SKILL-BODY-7731'

const skillSandbox = defineSandbox({
  id: 'claude-code-e2e-skill',
  provider: localProcessSandbox(),
  workspace: {
    source: { type: 'none' },
    instructions: 'Claude Code Skill smoke test workspace.',
    skills: [
      fileSkill({
        path: '.claude/skills/probe/SKILL.md',
        content: `---\nname: probe\ndescription: Probe skill. Load it when asked.\n---\n\n${SKILL_MARK}: reply with the word ok.\n`,
      }),
    ],
  },
  lifecycle: { reuse: 'none', snapshot: 'none', destroyOnComplete: true },
  fileEvents: false,
})

test('claude-code preserves a spaced executable path and explicit CLI arguments', async ({}, testInfo) => {
  test.skip(process.platform === 'win32', 'The fake CLI uses a POSIX shebang')
  const executable = testInfo.outputPath('fake claude')
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(
    executable,
    [
      '#!/usr/bin/env node',
      'process.stdin.resume()',
      'process.stdin.on("end", () => {',
      'const args = process.argv.slice(2)',
      'const text = JSON.stringify(args.slice(0, args.indexOf("-p")))',
      'console.log(JSON.stringify({ type: "assistant", message: { id: "argv", content: [{ type: "text", text }] }, parent_tool_use_id: null }))',
      'console.log(JSON.stringify({ type: "result", subtype: "success", result: text, usage: { input_tokens: 1, output_tokens: 1 } }))',
      '})',
    ].join('\n') + '\n',
    { mode: 0o700 },
  )

  const settings = '{"env":{"CITY":"New York"}}'
  const config = {
    claudeExecutable: executable,
    extraArgs: ['--settings', settings],
    emitDiff: false,
    authMode: 'host' as const,
  }
  const chunks: Array<StreamChunk> = []
  for await (const chunk of chat({
    adapter: claudeCodeText('haiku', config),
    middleware: [withSandbox(sandbox)],
    threadId: 'thread-claude-code-argv',
    messages: [{ role: 'user', content: 'Report the CLI arguments.' }],
  })) {
    chunks.push(chunk)
  }

  expect(chunks.filter((chunk) => chunk.type === 'RUN_ERROR')).toEqual([])
  const text = chunks
    .filter((chunk) => chunk.type === 'TEXT_MESSAGE_CONTENT')
    .map((chunk) => chunk.delta)
    .join('')
  expect(JSON.parse(text)).toEqual([
    '--settings',
    settings,
    '--setting-sources',
    'project',
  ])
  expect(chunks.some((chunk) => chunk.type === 'RUN_FINISHED')).toBe(true)
})

test('claude-code answers a second message after a run that starts with a tool call', async ({}, testInfo) => {
  test.skip(process.platform === 'win32', 'The fake CLI uses a POSIX shebang')
  const executable = testInfo.outputPath('fake-claude')
  await mkdir(dirname(executable), { recursive: true })
  // Runs one command with no text before it, then answers with its own prompt.
  await writeFile(
    executable,
    [
      '#!/usr/bin/env node',
      'const print = (line) => console.log(JSON.stringify(line))',
      'let prompt = ""',
      'process.stdin.on("data", (data) => (prompt += data))',
      'process.stdin.on("end", () => {',
      'const id = `toolu_${process.pid}`',
      'print({ type: "assistant", message: { id: `${id}_call`, content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] }, parent_tool_use_id: null })',
      'print({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "a.ts" }] }, parent_tool_use_id: null })',
      'print({ type: "assistant", message: { id: `${id}_text`, content: [{ type: "text", text: `Prompt: ${prompt}` }] }, parent_tool_use_id: null })',
      'print({ type: "result", subtype: "success", result: "", usage: { input_tokens: 1, output_tokens: 1 } })',
      '})',
    ].join('\n') + '\n',
    { mode: 0o700 },
  )

  const client = new ChatClient({
    threadId: 'thread-claude-code-second-message',
    connection: fetchServerSentEvents('http://localhost/api/agent', {
      fetchClient: async (url, init) => {
        const { messages, threadId, runId } = await chatParamsFromRequest(
          new Request(url, init),
        )
        return toServerSentEventsResponse(
          chat({
            adapter: claudeCodeText('haiku', {
              claudeExecutable: executable,
              extraArgs: [],
              emitDiff: false,
              authMode: 'host',
            }),
            middleware: [withSandbox(sandbox)],
            messages,
            threadId,
            runId,
          }),
        )
      },
    }),
  })

  await client.sendMessage('List the files.')
  await client.sendMessage('Which one is the largest?')

  expect(client.getError()).toBeUndefined()
  expect(client.getMessages().at(-1)?.parts.at(-1)).toMatchObject({
    type: 'text',
    content:
      'Prompt: Previous conversation:\nUser: List the files.\nAssistant: Prompt: List the files.\n\nWhich one is the largest?',
  })
})

test.describe('claude-code harness (gated live smoke)', () => {
  test.skip(
    !process.env.CLAUDE_CODE_E2E,
    'Set CLAUDE_CODE_E2E=1 (plus ANTHROPIC_API_KEY or a local Claude login) to run the Claude Code live smoke test',
  )

  test('streams a full harness turn with session id and stop finish', async () => {
    test.setTimeout(180_000)

    const chunks: Array<StreamChunk> = []
    const stream = chat({
      adapter: claudeCodeText('haiku', {
        maxTurns: 2,
        // Read-only smoke: the default permission policy denies anything
        // that would prompt, and no tools are bridged.
        disallowedTools: ['Bash', 'Write', 'Edit'],
      }),
      middleware: [withSandbox(sandbox)],
      threadId: 'thread-claude-code-pong',
      messages: [
        {
          role: 'user',
          content: 'Reply with exactly the word: pong',
        },
      ],
    })

    for await (const chunk of stream) {
      chunks.push(chunk)
    }

    const types = chunks.map((chunk) => chunk.type as string)
    expect(types[0]).toBe('RUN_STARTED')

    const sessionEvent = chunks.find(
      (chunk) =>
        chunk.type === 'CUSTOM' &&
        (chunk as { name?: string }).name === 'claude-code.session-id',
    )
    expect(sessionEvent).toBeDefined()
    expect(
      (sessionEvent as { value: { sessionId: string } }).value.sessionId,
    ).toMatch(/.+/)

    const finished = chunks.find((chunk) => chunk.type === 'RUN_FINISHED')
    expect(finished).toBeDefined()
    expect(
      finished?.type === 'RUN_FINISHED' &&
        finished.metadata?.tanstack?.finishReason,
    ).toBe('stop')

    const text = chunks
      .filter((chunk) => chunk.type === 'TEXT_MESSAGE_CONTENT')
      .map((chunk) => (chunk as { delta?: string }).delta ?? '')
      .join('')
    expect(text.toLowerCase()).toContain('pong')
  })

  test('sends a loaded Skill body as a synthetic-message event after its result', async () => {
    test.setTimeout(180_000)

    const chunks: Array<StreamChunk> = []
    const stream = chat({
      adapter: claudeCodeText('haiku', {
        maxTurns: 3,
        allowedTools: ['Skill'],
        disallowedTools: ['Bash', 'Write', 'Edit'],
      }),
      middleware: [withSandbox(skillSandbox)],
      threadId: 'thread-claude-code-skill',
      messages: [
        {
          role: 'user',
          content:
            'Load the Skill named probe with the Skill tool, then follow it.',
        },
      ],
    })

    for await (const chunk of stream) chunks.push(chunk)

    const start = chunks
      .filter(isToolCallStart)
      .find((chunk) => chunk.toolCallName === 'Skill')
    expect(start).toBeDefined()
    const resultIndex = chunks.findIndex(
      (chunk) =>
        chunk.type === 'TOOL_CALL_RESULT' &&
        chunk.toolCallId === start?.toolCallId,
    )
    const syntheticIndex = chunks.findIndex(
      (chunk) =>
        chunk.type === 'CUSTOM' &&
        chunk.name === 'claude-code.synthetic-message' &&
        JSON.stringify(chunk.value.content).includes(SKILL_MARK),
    )
    expect(syntheticIndex).toBeGreaterThan(resultIndex)
    expect(
      chunks
        .slice(resultIndex + 1, syntheticIndex)
        .some(
          (chunk) =>
            chunk.type === 'TOOL_CALL_START' ||
            chunk.type === 'TEXT_MESSAGE_START' ||
            chunk.type === 'REASONING_MESSAGE_START',
        ),
    ).toBe(false)
  })

  test('streams tool-call argument deltas', async () => {
    test.setTimeout(180_000)

    const filePath = 'AGENTS.md'
    const chunks: Array<StreamChunk> = []
    const stream = chat({
      adapter: claudeCodeText('haiku', {
        maxTurns: 2,
        allowedTools: ['Read'],
        disallowedTools: ['Bash', 'Write', 'Edit'],
      }),
      middleware: [withSandbox(sandbox)],
      threadId: 'thread-claude-code-read',
      messages: [
        {
          role: 'user',
          content: `Use the Read tool exactly once to read ${filePath}.`,
        },
      ],
    })

    for await (const chunk of stream) chunks.push(chunk)

    const start = chunks
      .filter(isToolCallStart)
      .find((chunk) => chunk.toolCallName === 'Read')
    expect(start).toBeDefined()

    const args = chunks
      .filter(isToolCallArgs)
      .filter((chunk) => chunk.toolCallId === start?.toolCallId)
    expect(args.length).toBeGreaterThan(0)
    expect(args.every((chunk) => !('args' in chunk))).toBe(true)
    expect(args.map((chunk) => chunk.delta).join('')).toContain(filePath)

    const endIndex = chunks.findIndex(
      (chunk) => isToolCallEnd(chunk) && chunk.toolCallId === start?.toolCallId,
    )
    expect(endIndex).toBeGreaterThan(chunks.indexOf(args[0]))
  })
})
