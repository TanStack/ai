import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { EventType, defineActivityType } from '@tanstack/ai'
import { HARNESS_EVENTS } from '../src'
import {
  applyDescription,
  applyEvent,
  applySnapshot,
  emptyState,
  messagesFromTranscript,
  withNotice,
  withUserMessage,
} from '../src/view/reduce'
import { at, childRun, custom, sessionSnapshot } from './view-fixtures'
import type { SandboxStatusContent, StreamChunk } from '@tanstack/ai'
import type { SessionEvent } from '../src'
import type { WaitingInput } from '../src/types'
import type { ItemFactory } from '../src/view/reduce'
import type { SessionViewState } from '../src/view/types'

const fold = (events: Array<SessionEvent>, start = emptyState()) =>
  events.reduce(applyEvent, start)

const factory: ItemFactory = {
  approval: (interrupt, call) => ({
    id: interrupt.id,
    ...(interrupt.toolCallId ? { toolCallId: interrupt.toolCallId } : {}),
    tool: call?.name ?? 'tool',
    args: call?.args,
    approve: () => {},
    reject: () => {},
  }),
  clientTool: (interrupt, call) => ({
    id: interrupt.id,
    ...(interrupt.toolCallId ? { toolCallId: interrupt.toolCallId } : {}),
    tool: call?.name ?? 'tool',
    args: call?.args,
    resolve: () => {},
    fail: () => {},
  }),
  question: (question) => ({
    id: question.questionId,
    message: question.message,
    answer: async () => ({ inputId: 'i', status: 'accepted' }),
  }),
  interrupt: (interrupt) => ({
    id: interrupt.id,
    reason: interrupt.reason,
    resolve: () => {},
    cancel: () => {},
  }),
  agent: (operation) => ({
    ...operation,
    send: async () => ({ inputId: 'i', status: 'accepted' }),
    cancel: async () => ({ inputId: 'i', status: 'accepted' }),
  }),
}

function assistantParts(state: SessionViewState) {
  const message = state.messages.find((item) => item.role === 'assistant')
  return message?.role === 'assistant' ? message.parts : []
}

describe('view reducer', () => {
  it('streams text and reasoning into one assistant message per turn', () => {
    const state = fold([
      at({
        type: EventType.REASONING_MESSAGE_CONTENT,
        messageId: 'r',
        delta: 'Think',
      }),
      at({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'm',
        delta: 'Hel',
      }),
      at({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta: 'lo' }),
      at(
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'n',
          delta: 'Next turn',
        },
        'op-2',
      ),
    ])
    expect(state.messages).toEqual([
      {
        id: 'turn-op-1',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: 'Think' },
          { type: 'text', text: 'Hello' },
        ],
      },
      {
        id: 'turn-op-2',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Next turn' }],
      },
    ])
  })

  it('builds tool calls from start, args, end, and a result in a later turn', () => {
    const state = fold([
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'remove',
      }),
      at({
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'c1',
        delta: '{"path":',
      }),
      at({
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'c1',
        delta: '"a.txt"}',
      }),
      at({ type: EventType.TOOL_CALL_END, toolCallId: 'c1' }),
      // The approved call finishes in the next turn.
      at(
        {
          type: EventType.TOOL_CALL_RESULT,
          toolCallId: 'c1',
          messageId: 'x',
          content: '"removed"',
        },
        'op-2',
      ),
    ])
    expect(state.messages).toHaveLength(1)
    expect(assistantParts(state)).toEqual([
      {
        type: 'tool-call',
        id: 'c1',
        name: 'remove',
        argsText: '{"path":"a.txt"}',
        args: { path: 'a.txt' },
        status: 'done',
        result: 'removed',
      },
    ])
  })

  it('takes the parsed input of an end with no args, and marks a failed result', () => {
    const state = fold([
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'search',
      }),
      at({ type: EventType.TOOL_CALL_END, toolCallId: 'c1', input: { q: 1 } }),
      at({
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 'c1',
        messageId: 'x',
        content: '{"error":"down"}',
        metadata: { tanstack: { state: 'output-error' } },
      }),
    ])
    expect(assistantParts(state)).toMatchObject([
      { id: 'c1', args: { q: 1 }, status: 'failed' },
    ])
  })

  it('keeps the app keys of a tool result metadata, as useChat does', () => {
    const state = fold([
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'search_docs',
      }),
      at({ type: EventType.TOOL_CALL_END, toolCallId: 'c1', input: {} }),
      at({
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 'c1',
        messageId: 'x',
        content: '{"answer":"42"}',
        metadata: { tanstack: { state: 'complete' }, sources: ['a'] },
      }),
    ])
    expect(assistantParts(state)).toMatchObject([
      { id: 'c1', status: 'done', resultMetadata: { sources: ['a'] } },
    ])
    // A later result with no app keys removes the earlier metadata.
    const replaced = fold(
      [
        at({
          type: EventType.TOOL_CALL_RESULT,
          toolCallId: 'c1',
          messageId: 'x',
          content: '{"answer":"43"}',
        }),
      ],
      state,
    )
    expect(assistantParts(replaced)[0]).not.toHaveProperty('resultMetadata')
  })

  it('ignores a tool result it has no call for', () => {
    const start = emptyState()
    const state = fold(
      [
        at({
          type: EventType.TOOL_CALL_RESULT,
          toolCallId: 'ghost',
          messageId: 'x',
          content: '1',
        }),
      ],
      start,
    )
    expect(state).toBe(start)
  })

  it('nests child agents with their own text and tool calls', () => {
    const child = { subagentRunId: 'child-1' }
    const state = fold([
      at({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'm',
        delta: 'Asking a helper.',
      }),
      at({ ...child, type: EventType.SUBAGENT_STARTED, name: 'claude_code' }),
      at({
        ...child,
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'c',
        delta: 'Done',
      }),
      at({
        ...child,
        type: EventType.TOOL_CALL_START,
        toolCallId: 't1',
        toolCallName: 'Edit',
      }),
      at({
        subagentRunId: 'grand-1',
        type: EventType.SUBAGENT_STARTED,
        name: 'inner',
        parentSubagentRunId: 'child-1',
      }),
      at({
        subagentRunId: 'grand-1',
        type: EventType.SUBAGENT_ERROR,
        message: 'no key',
      }),
      at({ ...child, type: EventType.SUBAGENT_FINISHED }),
    ])
    const [lead, agent] = assistantParts(state)
    expect(lead).toEqual({ type: 'text', text: 'Asking a helper.' })
    expect(agent).toMatchObject({
      type: 'agent',
      id: 'child-1',
      name: 'claude_code',
      status: 'done',
      parts: [
        { type: 'text', text: 'Done' },
        { type: 'tool-call', id: 't1', name: 'Edit', status: 'running' },
        {
          type: 'agent',
          id: 'grand-1',
          name: 'inner',
          status: 'failed',
          error: 'no key',
          parts: [],
        },
      ],
    })
  })

  it('a child that starts first gets its own assistant message', () => {
    const state = fold([
      at({
        subagentRunId: 'child-1',
        type: EventType.SUBAGENT_STARTED,
        name: 'codex',
      }),
    ])
    expect(state.messages).toEqual([
      {
        id: 'turn-op-1',
        role: 'assistant',
        parts: [
          {
            type: 'agent',
            id: 'child-1',
            name: 'codex',
            status: 'running',
            parts: [],
          },
        ],
      },
    ])
  })

  it('adds notices for errors, resumes, command text, and rejected inputs', () => {
    const state = fold([
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'slow',
      }),
      at({ type: EventType.RUN_ERROR, message: 'boom' }),
      custom(HARNESS_EVENTS.operationResumed, {}),
      at(
        {
          type: EventType.CUSTOM,
          name: 'harness.command.result',
          value: { name: 'goal', result: 'Goal: x' },
        },
        'op-c',
      ),
      at(
        {
          type: EventType.CUSTOM,
          name: 'harness.command.result',
          value: { name: 'stats', result: { ok: true } },
        },
        'op-d',
      ),
      custom(HARNESS_EVENTS.inputRejected, { inputId: 'i', reason: 'busy' }),
      custom(HARNESS_EVENTS.inputRejected, { inputId: 'j' }),
    ])
    expect(state.messages.filter((item) => item.role === 'notice')).toEqual([
      { id: 'notice-1', role: 'notice', kind: 'error', text: 'Error: boom' },
      {
        id: 'notice-2',
        role: 'notice',
        kind: 'info',
        text: 'Resumed a turn that a crash stopped.',
      },
      { id: 'notice-3', role: 'notice', kind: 'command', text: 'Goal: x' },
      {
        id: 'notice-4',
        role: 'notice',
        kind: 'rejected',
        text: 'Not accepted: busy',
      },
      {
        id: 'notice-5',
        role: 'notice',
        kind: 'rejected',
        text: 'Not accepted: unknown reason',
      },
    ])
    expect(assistantParts(state)[0]).toMatchObject({ status: 'failed' })
  })

  it('keeps sign-ins per connector and clears them when a chat turn starts', () => {
    const signedOut = fold([
      custom(HARNESS_EVENTS.authRequired, {
        connector: 'notion',
        url: 'https://a',
      }),
      custom(HARNESS_EVENTS.authRequired, {
        connector: 'notion',
        url: 'https://b',
        userCode: 'X1',
      }),
      custom(HARNESS_EVENTS.authRequired, { connector: 'github' }),
    ])
    expect(signedOut.signIns).toEqual([
      { connector: 'notion', url: 'https://b', userCode: 'X1' },
      { connector: 'github' },
    ])
    const next = applyEvent(
      signedOut,
      custom(HARNESS_EVENTS.operationStarted, {
        operationId: 'op-9',
        kind: 'chat',
      }),
    )
    expect(next.signIns).toEqual([])
  })

  it('clears the sign-in of a connector when its connect command ends', () => {
    const connected = fold([
      custom(HARNESS_EVENTS.authRequired, {
        connector: 'notion',
        url: 'https://a',
      }),
      custom(HARNESS_EVENTS.authRequired, {
        connector: 'linear',
        url: 'https://b',
      }),
      custom('harness.command.result', {
        name: 'connect:notion',
        result: 'Connected to Notion.',
      }),
    ])
    expect(connected.signIns).toEqual([
      { connector: 'linear', url: 'https://b' },
    ])
    expect(connected.messages.at(-1)).toMatchObject({
      role: 'notice',
      kind: 'command',
      text: 'Connected to Notion.',
    })
  })

  it('follows plugin state and config values', () => {
    const described = applyDescription(emptyState(), {
      commands: [],
      tools: [],
      config: [
        {
          key: 'mode',
          owner: 'p',
          value: 'build',
          option: { type: 'text', default: 'build' },
        },
      ],
    })
    const state = fold(
      [
        at(
          {
            type: EventType.STATE_SNAPSHOT,
            snapshot: { plugins: { 'tanstack/goal': { round: 2 } } },
          },
          'session',
        ),
        custom(HARNESS_EVENTS.configChanged, { key: 'mode', value: 'plan' }),
      ],
      described,
    )
    expect(state.plugins).toEqual({ 'tanstack/goal': { round: 2 } })
    expect(state.config[0]?.value).toBe('plan')
  })

  it('reads status, approvals, questions, and agents from the snapshot, and keeps item identity', () => {
    const withCall = fold([
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'remove',
      }),
      at({ type: EventType.TOOL_CALL_ARGS, toolCallId: 'c1', delta: '{}' }),
      at({ type: EventType.TOOL_CALL_END, toolCallId: 'c1' }),
    ])
    const waiting = sessionSnapshot({
      status: 'requires_action',
      interrupts: [{ id: 'int-1', reason: 'tool_approval', toolCallId: 'c1' }],
      questions: [{ questionId: 'q1', message: 'Sure?' }],
      activeOperations: [{ id: 'op-a', kind: 'agent', agent: 'pricer' }],
      queuedTurns: 1,
      plugins: { p: 1 },
    })
    const first = applySnapshot(withCall, waiting, factory, { initial: true })
    expect(first.status).toBe('requires_action')
    expect(first.queuedTurns).toBe(1)
    expect(first.approvals).toMatchObject([
      { id: 'int-1', tool: 'remove', args: {} },
    ])
    expect(first.questions).toMatchObject([{ id: 'q1', message: 'Sure?' }])
    expect(first.agents).toMatchObject([{ id: 'op-a', name: 'pricer' }])
    expect(first.plugins).toEqual({ p: 1 })
    expect(assistantParts(first)[0]).toMatchObject({ status: 'needs-approval' })

    const again = applySnapshot(
      first,
      { ...waiting, plugins: { p: 2 } },
      factory,
    )
    expect(again).toBe(first)
  })

  it('reads the waiting inputs from the snapshot, and keeps their identity', () => {
    // Each snapshot gets a new copy, as one from the session does.
    const later: WaitingInput = {
      inputId: 'in-1',
      delivery: 'queue',
      message: 'later',
    }
    const first = applySnapshot(
      emptyState(),
      sessionSnapshot({ waitingInputs: [{ ...later }] }),
      factory,
    )
    expect(first.waitingInputs).toEqual([
      { inputId: 'in-1', delivery: 'queue', message: 'later' },
    ])
    expect(
      applySnapshot(
        first,
        sessionSnapshot({ waitingInputs: [{ ...later }] }),
        factory,
      ),
    ).toBe(first)

    const moved = applySnapshot(
      first,
      sessionSnapshot({ waitingInputs: [{ ...later, delivery: 'steer' }] }),
      factory,
    )
    expect(moved.waitingInputs).toEqual([
      { inputId: 'in-1', delivery: 'steer', message: 'later' },
    ])
    // A snapshot without the list has no waiting inputs.
    expect(
      applySnapshot(moved, sessionSnapshot(), factory).waitingInputs,
    ).toEqual([])
  })

  it('reads a client tool interrupt as a client tool, not an approval', () => {
    const withCall = fold([
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'openScreen',
      }),
      at({ type: EventType.TOOL_CALL_END, toolCallId: 'c1' }),
    ])
    const waiting = sessionSnapshot({
      status: 'requires_action',
      interrupts: [
        {
          id: 'client_tool_c1',
          reason: 'tanstack:client_tool_execution',
          toolCallId: 'c1',
          metadata: {
            'tanstack:interruptBinding': {
              v: 1,
              kind: 'client-tool-execution',
              interruptId: 'client_tool_c1',
              toolName: 'openScreen',
              toolCallId: 'c1',
              outputSchemaHash: 'out',
              responseSchemaHash: 'response',
            },
          },
        },
      ],
    })
    const first = applySnapshot(withCall, waiting, factory)
    expect(first.approvals).toEqual([])
    expect(first.clientTools).toMatchObject([
      { id: 'client_tool_c1', toolCallId: 'c1', tool: 'openScreen' },
    ])
    // The call runs in the UI. It does not wait for a yes or no.
    expect(assistantParts(first)[0]).toMatchObject({ status: 'running' })
    expect(applySnapshot(first, waiting, factory)).toBe(first)
  })

  it('reads a sign-in interrupt as a sign-in, not an approval', () => {
    const waiting = sessionSnapshot({
      status: 'requires_action',
      interrupts: [
        {
          id: 'mcp_input_c1',
          reason: 'auth_required',
          toolCallId: 'c1',
          metadata: {
            'tanstack:interruptPayload': {
              kind: 'form',
              request: { connector: 'github', url: 'https://example.test/a' },
            },
          },
        },
      ],
    })
    const first = applySnapshot(emptyState(), waiting, factory)
    expect(first.approvals).toEqual([])
    expect(first.signIns).toEqual([
      { connector: 'github', url: 'https://example.test/a' },
    ])
    expect(applySnapshot(first, waiting, factory)).toBe(first)
  })

  it('hides the continue note of a retry after a reload', () => {
    const messages = messagesFromTranscript([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Part one' },
      {
        role: 'user',
        content: 'Continue.',
        metadata: { tanstack: { synthetic: true } },
      },
    ])
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ])
  })

  it('builds messages from a saved transcript', () => {
    const messages = messagesFromTranscript([
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: 'Checking.',
        thinking: [{ content: 'plan' }],
        toolCalls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'read', arguments: '{"a":1}' },
          },
        ],
      },
      { role: 'tool', content: '"file text"', toolCallId: 'c1' },
    ])
    expect(messages).toEqual([
      { id: 'history-0', role: 'user', text: 'hi' },
      {
        id: 'history-1',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: 'plan' },
          { type: 'text', text: 'Checking.' },
          {
            type: 'tool-call',
            id: 'c1',
            name: 'read',
            argsText: '{"a":1}',
            args: { a: 1 },
            status: 'done',
            result: 'file text',
          },
        ],
      },
    ])
  })

  it('keeps the app keys of a saved tool result metadata, not the reserved ones', () => {
    const call = (id: string) => ({
      id,
      type: 'function' as const,
      function: { name: 'search_docs', arguments: '{}' },
    })
    const messages = messagesFromTranscript([
      { role: 'assistant', content: null, toolCalls: [call('c1'), call('c2')] },
      {
        role: 'tool',
        content: '"found"',
        toolCallId: 'c1',
        metadata: { tanstack: { state: 'complete' }, sources: ['a'] },
      },
      // A handoff result has only the keys of the harness.
      {
        role: 'tool',
        content: '"handed off"',
        toolCallId: 'c2',
        metadata: { harness: { handoff: { by: 'tool' } } },
      },
    ])
    const [message] = messages
    expect(message?.role === 'assistant' && message.parts).toEqual([
      expect.objectContaining({ id: 'c1', resultMetadata: { sources: ['a'] } }),
      expect.not.objectContaining({ resultMetadata: expect.anything() }),
    ])
  })

  it('numbers notices by position', () => {
    const state = withNotice(withNotice(emptyState(), 'ui', 'a'), 'ui', 'b')
    expect(state.messages.map((item) => item.id)).toEqual([
      'notice-0',
      'notice-1',
    ])
  })

  // A user message, then a turn with text, a tool call, and a child agent.
  const placed = fold(
    [
      at({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta: 'Hi' }),
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'read',
      }),
      at({
        subagentRunId: 'child-1',
        type: EventType.SUBAGENT_STARTED,
        name: 'helper',
      }),
    ],
    withUserMessage(emptyState(), 'hi'),
  )
  const unchanged: Array<[string, SessionEvent]> = [
    [
      'an empty delta',
      at({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta: '' }),
    ],
    [
      'an empty delta of a child',
      at({
        subagentRunId: 'child-1',
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'c',
        delta: '',
      }),
    ],
    [
      'text of a child it does not know',
      at({
        subagentRunId: 'ghost',
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'g',
        delta: 'boo',
      }),
    ],
    [
      'a tool call start that repeats an id',
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'read',
      }),
    ],
    [
      'args of a tool call it does not know',
      at({ type: EventType.TOOL_CALL_ARGS, toolCallId: 'ghost', delta: '{}' }),
    ],
    [
      'a result of a tool call it does not know',
      at({
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 'ghost',
        messageId: 'x',
        content: '1',
      }),
    ],
    [
      'a child start that repeats an id',
      at({
        subagentRunId: 'child-1',
        type: EventType.SUBAGENT_STARTED,
        name: 'helper',
      }),
    ],
    ['a run error of a child', at(childRun.error)],
    [
      'a state snapshot without plugins',
      at({ type: EventType.STATE_SNAPSHOT, snapshot: { other: 1 } }, 'session'),
    ],
    [
      'an event it does not show',
      at({ type: EventType.RUN_STARTED, threadId: 't', runId: 'r' }),
    ],
    [
      'a config change for a key it does not know',
      custom(HARNESS_EVENTS.configChanged, { key: 'ghost', value: 1 }),
    ],
    [
      'a config change without a key',
      custom(HARNESS_EVENTS.configChanged, { value: 1 }),
    ],
    [
      'a command result with no text',
      custom('harness.command.result', { name: 'stats', result: '' }),
    ],
    [
      'a sign-in request without a connector',
      custom(HARNESS_EVENTS.authRequired, { url: 'https://a' }),
    ],
    [
      'a chat start with no sign-ins',
      custom(HARNESS_EVENTS.operationStarted, {
        operationId: 'op-2',
        kind: 'chat',
      }),
    ],
    ['a custom event it does not know', custom('app.unknown', null)],
  ]

  it.each(unchanged)('returns the same state for %s', (_name, entry) => {
    expect(applyEvent(placed, entry)).toBe(placed)
  })

  it('routes child events to the right agent among nested and sibling agents', () => {
    const state = fold([
      at({
        subagentRunId: 'child-1',
        type: EventType.SUBAGENT_STARTED,
        name: 'helper',
      }),
      at({
        subagentRunId: 'grand-1',
        type: EventType.SUBAGENT_STARTED,
        name: 'inner',
        parentSubagentRunId: 'child-1',
      }),
      at({
        subagentRunId: 'child-2',
        type: EventType.SUBAGENT_STARTED,
        name: 'fixer',
      }),
      // Its parent is unknown, so it goes to the top level.
      at({
        subagentRunId: 'child-3',
        type: EventType.SUBAGENT_STARTED,
        name: 'lost',
        parentSubagentRunId: 'ghost',
      }),
      at({
        subagentRunId: 'child-2',
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'c2',
        delta: 'two',
      }),
      at({
        subagentRunId: 'grand-1',
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'g1',
        delta: 'inner',
      }),
      at({
        subagentRunId: 'child-2',
        type: EventType.TOOL_CALL_START,
        toolCallId: 't2',
        toolCallName: 'Edit',
      }),
      at({
        subagentRunId: 'child-2',
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 't2',
        messageId: 'r2',
        content: '{"ok":true}',
      }),
    ])
    expect(assistantParts(state)).toEqual([
      {
        type: 'agent',
        id: 'child-1',
        name: 'helper',
        status: 'running',
        parts: [
          {
            type: 'agent',
            id: 'grand-1',
            name: 'inner',
            status: 'running',
            parts: [{ type: 'text', text: 'inner' }],
          },
        ],
      },
      {
        type: 'agent',
        id: 'child-2',
        name: 'fixer',
        status: 'running',
        parts: [
          { type: 'text', text: 'two' },
          {
            type: 'tool-call',
            id: 't2',
            name: 'Edit',
            argsText: '',
            args: undefined,
            status: 'done',
            result: { ok: true },
          },
        ],
      },
      {
        type: 'agent',
        id: 'child-3',
        name: 'lost',
        status: 'running',
        parts: [],
      },
    ])
  })

  it('keeps content parts of a tool result, and text that is not JSON', () => {
    const state = fold([
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'shot',
      }),
      at({
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 'c1',
        messageId: 'r1',
        content: [{ type: 'text', text: 'see the image' }],
      }),
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c2',
        toolCallName: 'say',
      }),
      at({ type: EventType.TOOL_CALL_ARGS, toolCallId: 'c2', delta: 'loud' }),
      at({ type: EventType.TOOL_CALL_END, toolCallId: 'c2' }),
      at({
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 'c2',
        messageId: 'r2',
        content: 'plain words',
      }),
    ])
    expect(assistantParts(state)).toEqual([
      {
        type: 'tool-call',
        id: 'c1',
        name: 'shot',
        argsText: '',
        args: undefined,
        status: 'done',
        result: [{ type: 'text', text: 'see the image' }],
      },
      {
        type: 'tool-call',
        id: 'c2',
        name: 'say',
        argsText: 'loud',
        args: 'loud',
        status: 'done',
        result: 'plain words',
      },
    ])
  })

  it('marks only running tool calls as failed on a run error', () => {
    const state = fold([
      at({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'm',
        delta: 'Trying.',
      }),
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c1',
        toolCallName: 'read',
      }),
      at({
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 'c1',
        messageId: 'r',
        content: '"ok"',
      }),
      at({
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c2',
        toolCallName: 'write',
      }),
      at({ type: EventType.RUN_ERROR, message: 'boom' }),
    ])
    expect(
      assistantParts(state).map((part) =>
        part.type === 'tool-call' ? `${part.id}:${part.status}` : part.type,
      ),
    ).toEqual(['text', 'c1:done', 'c2:failed'])
  })

  it('adds only a notice for a run error with no running tool call', () => {
    const state = fold([at({ type: EventType.RUN_ERROR, message: 'boom' })])
    expect(state.messages).toEqual([
      { id: 'notice-0', role: 'notice', kind: 'error', text: 'Error: boom' },
    ])
  })

  it('finds tool calls in earlier turns, names unnamed agents, and skips other operations', () => {
    const turns = fold(
      [
        at({
          type: EventType.TOOL_CALL_START,
          toolCallId: 'c1',
          toolCallName: 'read',
        }),
        at(
          {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'n',
            delta: 'Next.',
          },
          'op-2',
        ),
      ],
      withUserMessage(emptyState(), 'hi'),
    )
    const state = applySnapshot(
      turns,
      sessionSnapshot({
        interrupts: [
          { id: 'i1', reason: 'tool_approval', toolCallId: 'c1' },
          { id: 'i2', reason: 'tool_approval', toolCallId: 'ghost' },
          { id: 'i3', reason: 'confirm' },
        ],
        activeOperations: [
          { id: 'op-a', kind: 'agent' },
          { id: 'op-c', kind: 'chat' },
        ],
      }),
      factory,
    )
    expect(state.approvals.map((item) => item.tool)).toEqual([
      'read',
      'tool',
      'tool',
    ])
    expect(state.agents).toMatchObject([{ id: 'op-a', name: 'agent' }])
    expect(state.messages[1]).toMatchObject({
      parts: [{ id: 'c1', status: 'needs-approval' }],
    })
    expect(state.messages[0]).toBe(turns.messages[0])
    expect(state.messages[2]).toBe(turns.messages[2])
  })

  it('builds transcript messages from content parts, saved ids, and failed tool results', () => {
    const messages = messagesFromTranscript([
      {
        id: 'saved-1',
        role: 'user',
        content: [
          { type: 'text', content: 'Look at ' },
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/a.png' },
          },
          { type: 'text', content: 'this.' },
        ],
      },
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'read', arguments: 'not json' },
          },
        ],
      },
      {
        role: 'tool',
        content: 'no such file',
        toolCallId: 'c1',
        error: 'ENOENT',
      },
      // A result whose call is not in the transcript.
      { role: 'tool', content: 'orphan', toolCallId: 'ghost' },
      { role: 'assistant', content: '' },
    ])
    expect(messages).toEqual([
      { id: 'saved-1', role: 'user', text: 'Look at this.' },
      {
        id: 'history-1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            id: 'c1',
            name: 'read',
            argsText: 'not json',
            args: 'not json',
            status: 'failed',
            result: 'no such file',
          },
        ],
      },
      { id: 'history-4', role: 'assistant', parts: [] },
    ])
  })

  it('keeps the result of a child agent', () => {
    const child = { subagentRunId: 'child-1' }
    const state = fold([
      at({ ...child, type: EventType.SUBAGENT_STARTED, name: 'pricer' }),
      at({
        ...child,
        type: EventType.SUBAGENT_FINISHED,
        result: { price: 12 },
      }),
    ])

    expect(assistantParts(state)).toMatchObject([
      { type: 'agent', status: 'done', result: { price: 12 } },
    ])
  })

  it('drops the text of a failed attempt on a retry, and keeps it when the model continues', () => {
    const called = at({
      type: EventType.TOOL_CALL_START,
      toolCallId: 'c1',
      toolCallName: 'list',
    })
    const ended = at({
      type: EventType.TOOL_CALL_RESULT,
      toolCallId: 'c1',
      messageId: 'x',
      content: '[]',
    })
    const partial = at({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'm',
      delta: 'Half an ans',
    })
    const retry = (continued: boolean) =>
      at({
        type: EventType.CUSTOM,
        name: HARNESS_EVENTS.turnRetry,
        value: { operationId: 'op-1', retries: 1, continued },
      })

    const again = fold([called, ended, partial, retry(false)])
    const continued = fold([called, ended, partial, retry(true)])

    expect(assistantParts(again)).toMatchObject([
      { type: 'tool-call', id: 'c1', status: 'done' },
    ])
    expect(assistantParts(continued)).toHaveLength(2)
  })

  it('keeps the text of an earlier model call on a retry', () => {
    const start = (messageId: string) =>
      at({ type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' })
    const says = (messageId: string, delta: string) =>
      at({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta })

    const state = fold([
      start('m1'),
      says('m1', 'One.'),
      // A steer joined, so a second model call runs. It fails.
      start('m2'),
      says('m2', 'Tw'),
      at({
        type: EventType.CUSTOM,
        name: HARNESS_EVENTS.turnRetry,
        value: { operationId: 'op-1', retries: 1, continued: false },
      }),
    ])

    expect(assistantParts(state)).toEqual([{ type: 'text', text: 'One.' }])
  })

  it('finds the call of an approval inside a child agent, and marks it', () => {
    const child = { subagentRunId: 'child-1' }
    const state = fold([
      at({ ...child, type: EventType.SUBAGENT_STARTED, name: 'cleaner' }),
      at({
        ...child,
        type: EventType.TOOL_CALL_START,
        toolCallId: 'c2',
        toolCallName: 'remove',
      }),
      at({
        ...child,
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'c2',
        delta: '{"path":"a.txt"}',
      }),
      at({ ...child, type: EventType.TOOL_CALL_END, toolCallId: 'c2' }),
    ])
    const waiting = sessionSnapshot({
      status: 'requires_action',
      interrupts: [
        { id: 'i1', reason: 'tool_call', toolCallId: 'c2', ...child },
      ],
    })

    const next = applySnapshot(state, waiting, factory)

    expect(next.approvals).toMatchObject([
      { id: 'i1', tool: 'remove', args: { path: 'a.txt' } },
    ])
    expect(assistantParts(next)).toMatchObject([
      { type: 'agent', parts: [{ id: 'c2', status: 'needs-approval' }] },
    ])
  })

  it('adds an agent part after a saved agent call, failed when the child failed', () => {
    const call = (id: string) => ({
      id,
      type: 'function' as const,
      function: { name: 'writer', arguments: '{}' },
    })
    const messages = messagesFromTranscript([
      { role: 'assistant', content: null, toolCalls: [call('c1'), call('c2')] },
      {
        role: 'tool',
        toolCallId: 'c1',
        content: JSON.stringify({ subagentRunId: 's1', result: 'ok' }),
      },
      {
        role: 'tool',
        toolCallId: 'c2',
        content: JSON.stringify({ subagentRunId: 's2', error: 'no key' }),
      },
    ])

    expect(messages).toMatchObject([
      {
        parts: [
          { type: 'tool-call', id: 'c1' },
          { type: 'agent', id: 's1', status: 'done', parts: [] },
          { type: 'tool-call', id: 'c2' },
          { type: 'agent', id: 's2', status: 'failed', error: 'no key' },
        ],
      },
    ])
  })

  it('starts a message of the target at a handoff, and names the agent on it', () => {
    const handoff = (to: string | null) =>
      at({
        type: EventType.CUSTOM,
        name: HARNESS_EVENTS.handoff,
        value: { from: null, to, by: 'tool', runId: 'op-1' },
      })
    const state = fold([
      at({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta: 'Hi' }),
      handoff('billing'),
      at({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'n',
        delta: 'Billing here',
      }),
      handoff(null),
      handoff(null),
      at({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'o',
        delta: 'Back',
      }),
    ])
    expect(state.messages).toEqual([
      {
        id: 'turn-op-1',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Hi' }],
      },
      {
        id: 'turn-op-1:1',
        role: 'assistant',
        agent: 'billing',
        parts: [{ type: 'text', text: 'Billing here' }],
      },
      {
        id: 'turn-op-1:2',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Back' }],
      },
    ])
  })

  it('names the routed agent of a turn from its start, not a tool-mode child', () => {
    const plan = { tanstack: { subagentPlan: { steps: [] } } }
    const state = fold([
      at({
        subagentRunId: 'child-1',
        type: EventType.SUBAGENT_STARTED,
        name: 'helper',
      }),
      at(
        {
          subagentRunId: 'child-2',
          type: EventType.SUBAGENT_STARTED,
          name: 'billing',
          metadata: plan,
        },
        'op-2',
      ),
    ])
    expect(
      state.messages.map((message) =>
        message.role === 'assistant' ? message.agent : message.role,
      ),
    ).toEqual([undefined, 'billing'])
  })

  it('reads the agent of a saved message from metadata.harness.agent', () => {
    const messages = messagesFromTranscript([
      { role: 'user', content: 'refund' },
      {
        role: 'assistant',
        content: 'billing:\nRefunded',
        metadata: { harness: { agent: 'billing' } },
      },
      { role: 'assistant', content: 'Main again' },
    ])
    expect(
      messages.map((message) =>
        message.role === 'assistant' ? message.agent : message.role,
      ),
    ).toEqual(['user', 'billing', undefined])
  })

  it('adds no empty message for a handoff to a person or an operator hand-back', () => {
    const state = fold([
      at({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta: 'Hi' }),
      at({
        type: EventType.CUSTOM,
        name: HARNESS_EVENTS.handoff,
        value: { from: null, to: { human: true }, by: 'tool', runId: 'op-1' },
      }),
      at(
        {
          type: EventType.CUSTOM,
          name: HARNESS_EVENTS.handoff,
          value: { from: { human: true }, to: 'billing', by: 'operator' },
        },
        'session',
      ),
    ])
    expect(state.messages).toEqual([
      {
        id: 'turn-op-1',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Hi' }],
      },
    ])
  })

  it('shows the files of an operator reply with the reply, not as a user message', () => {
    const media = {
      id: 'med-1',
      threadId: 't1',
      kind: 'image',
      mimeType: 'image/png',
      name: 'screen.png',
      size: 3,
      source: 'user',
      createdAt: 1,
    }
    const messages = messagesFromTranscript([
      { role: 'user', content: 'Help' },
      {
        id: 'operator-in-1',
        role: 'assistant',
        content: 'See this',
        metadata: { harness: { operator: 'bea' } },
      },
      {
        id: 'operator-in-1:media',
        role: 'user',
        content: [
          { type: 'text', content: 'The operator attached these files.' },
          {
            type: 'image',
            source: {
              type: 'url',
              value: 'harness-media:med-1',
              mimeType: 'image/png',
            },
          },
        ],
        metadata: {
          harness: {
            operator: 'bea',
            operatorAttachment: true,
            media: [media],
          },
        },
      },
    ])
    expect(messages).toMatchObject([
      { role: 'user', text: 'Help' },
      {
        id: 'operator-in-1',
        role: 'assistant',
        parts: [
          { type: 'text', text: 'See this' },
          { type: 'media', id: 'med-1', name: 'screen.png' },
        ],
      },
    ])
    expect(messages).toHaveLength(2)
  })
})

describe('view reducer activities', () => {
  const deployProgress = defineActivityType({
    activityType: 'deploy.progress',
    contentSchema: z.object({ lines: z.array(z.string()) }),
  })

  /** An `ACTIVITY_SNAPSHOT` that replaces the activity `id`. */
  const snapshotEvent = (
    id: string,
    activityType: string,
    content: Record<string, unknown>,
  ): StreamChunk => ({
    type: EventType.ACTIVITY_SNAPSHOT,
    messageId: id,
    activityType,
    content,
    replace: true,
  })

  /** Two activities, each changed once by the second operation. */
  const changed = () =>
    fold([
      at(
        snapshotEvent('sandbox-run-1', 'sandbox.status', {
          status: 'starting',
          provider: 'e2b',
        }),
      ),
      at(snapshotEvent('deploy-1', 'deploy.progress', { lines: ['build'] })),
      at(
        {
          type: EventType.ACTIVITY_DELTA,
          messageId: 'deploy-1',
          activityType: 'deploy.progress',
          patch: [{ op: 'add', path: '/lines/-', value: 'test' }],
        },
        'op-2',
      ),
      at(
        snapshotEvent('sandbox-run-1', 'sandbox.status', {
          status: 'ready',
          provider: 'e2b',
        }),
        'op-2',
      ),
    ])

  it('changes an activity in place by id, and keeps the operation that first sent it', () => {
    expect(changed().activities).toEqual([
      {
        id: 'sandbox-run-1',
        activityType: 'sandbox.status',
        content: { status: 'ready', provider: 'e2b' },
        operationId: 'op-1',
      },
      {
        id: 'deploy-1',
        activityType: 'deploy.progress',
        content: { lines: ['build', 'test'] },
        operationId: 'op-1',
      },
    ])
  })

  it('reads a built-in type with ===, and another type with is()', () => {
    const { activities } = changed()

    const statuses: Array<SandboxStatusContent['status']> = activities.flatMap(
      (item) =>
        item.activityType === 'sandbox.status' ? [item.content.status] : [],
    )
    const lines: Array<string> = activities.flatMap((item) =>
      deployProgress.is(item) ? item.content.lines : [],
    )

    expect(statuses).toEqual(['ready'])
    expect(lines).toEqual(['build', 'test'])
  })

  it('takes the activities from the first snapshot only', () => {
    const activity = {
      id: 'deploy-1',
      activityType: 'deploy.progress',
      content: { lines: ['build'] },
      operationId: 'op-1',
    }
    const first = applySnapshot(
      emptyState(),
      sessionSnapshot({ activities: [activity] }),
      factory,
      { initial: true },
    )
    expect(first.activities).toEqual([activity])

    // A later snapshot can be older or newer than the events of the view.
    const later = applySnapshot(
      first,
      sessionSnapshot({ activities: [] }),
      factory,
    )
    expect(later.activities).toBe(first.activities)

    // A snapshot with no list has no activities.
    expect(
      applySnapshot(emptyState(), sessionSnapshot(), factory, {
        initial: true,
      }).activities,
    ).toEqual([])
  })
})
