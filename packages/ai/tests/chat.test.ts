import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chat, createChatOptions } from '../src/activities/chat/index'
import { maxIterations } from '../src/activities/chat/agent-loop-strategies'
import { defineInterrupt } from '../src/interrupt-definition'
import {
  genericInterruptContinuationFromDescriptor,
  wrapGenericInterruptContinuation,
} from '../src/generic-interrupt-continuation'
import { defineChatMiddleware } from '../src/activities/chat/middleware/define'
import { modelMessagesToUIMessages } from '../src/activities/chat/messages'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import { fakeText } from '../src/testing'
import { DISCOVERY_TOOL_NAME } from '../src/activities/chat/tools/lazy-tool-manager'
import { EventType } from '../src/types'
import {
  chunk,
  clientTool,
  collectChunks,
  createMockAdapter,
  ev,
  serverTool,
} from './test-utils'
import { tanstackMetadata } from '../src/utilities/merge-metadata'
import { approvalReplyContent } from '../src/utilities/tool-result'
import {
  asStoredReplay,
  isStoredReplayChunk,
} from '../src/utilities/stored-replay'
import type {
  ModelMessage,
  RunAgentResumeItem,
  StreamChunk,
  Tool,
  UIMessage,
} from '../src/types'
import type {
  ChatMiddleware,
  ChatResumeToolState,
} from '../src/activities/chat/middleware/types'

/**
 * App-owned tool budget middleware (docs recipe). Not a library export —
 * used here to lock hook behavior for #964 fan-out budgets.
 */
function toolCallBudget(options: {
  max?: number
  maxPerTurn?: number
}): ChatMiddleware {
  const { max, maxPerTurn } = options
  let perTurn = 0
  return {
    name: 'tool-call-budget',
    onIteration() {
      perTurn = 0
    },
    onToolPhaseComplete() {
      perTurn = 0
    },
    onBeforeToolCall() {
      if (maxPerTurn == null) return undefined
      perTurn += 1
      if (perTurn > maxPerTurn) {
        return {
          type: 'skip' as const,
          result: {
            error: `Skipped: exceeded maxToolCallsPerTurn (${maxPerTurn})`,
          },
        }
      }
      return undefined
    },
    onShouldContinue(_ctx, state) {
      if (max != null && state.toolCallCount >= max) return false
      return undefined
    },
  }
}

/** Lazy server tool (has execute, lazy: true). */
function lazyServerTool(name: string, executeFn: (args: any) => any): Tool {
  return {
    name,
    description: `Lazy tool: ${name}`,
    execute: executeFn,
    lazy: true,
  }
}

function expectSingleRunFinished(
  chunks: Array<StreamChunk>,
): Extract<StreamChunk, { type: 'RUN_FINISHED' }> {
  const terminals = chunks.filter(
    (chunk): chunk is Extract<StreamChunk, { type: 'RUN_FINISHED' }> =>
      chunk.type === 'RUN_FINISHED',
  )
  expect(terminals).toHaveLength(1)
  return terminals[0]!
}

// Records the ephemeral interrupt terminal ordering (messages snapshot, then
// optional state snapshot, then the RUN_FINISHED interrupt outcome). The
// ephemeral path requires no persistence gateway.
function interruptSnapshotMiddleware(sequence?: Array<string>) {
  return defineChatMiddleware({
    name: 'test-interrupt-snapshot',
    async onChunk(_ctx, value) {
      if (value.type === EventType.MESSAGES_SNAPSHOT) {
        sequence?.push('messages')
      } else if (value.type === EventType.STATE_SNAPSHOT) {
        sequence?.push('state')
      }
    },
  })
}

function resumeStateMiddleware(resumeToolState: ChatResumeToolState) {
  return defineChatMiddleware({
    name: 'test-interrupt-resume-state',
    onConfig() {
      return { resumeToolState }
    },
  })
}

// ============================================================================
// Tests
// ============================================================================

describe('chat()', () => {
  // ==========================================================================
  // Streaming text (no tools)
  // ==========================================================================
  describe('streaming text (no tools)', () => {
    it('turns an exact interrupt replay signal into a successful terminal', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const replay = defineChatMiddleware({
        name: 'test-interrupt-replay',
        onConfig(ctx) {
          if (ctx.phase !== 'init') return
          const error = new Error('already committed')
          error.name = 'InterruptReplaySignal'
          Object.defineProperty(error, 'continuationRunId', {
            value: 'committed-run',
            enumerable: true,
          })
          throw error
        },
      })

      const chunks = await collectChunks(
        chat({
          adapter,
          messages: [],
          threadId: 'thread-1',
          runId: 'replay-run',
          parentRunId: 'interrupted-run',
          middleware: [replay],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(calls).toHaveLength(0)
      expect(chunks).toEqual([
        expect.objectContaining({
          type: EventType.RUN_FINISHED,
          threadId: 'thread-1',
          runId: 'replay-run',
          outcome: { type: 'success' },
        }),
      ])
    })

    it('turns interrupt validation failures into one structured error terminal', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const onError = vi.fn()
      const errors = [
        {
          scope: 'item',
          interruptId: 'interrupt-1',
          code: 'invalid-payload',
          message: 'The interrupt payload is invalid.',
          source: 'server',
          retryable: false,
          threadId: 'thread-1',
          interruptedRunId: 'interrupted-run',
          generation: 1,
        },
      ] as const
      const validation = defineChatMiddleware({
        name: 'test-interrupt-validation-failure',
        onConfig(ctx) {
          if (ctx.phase !== 'init') return
          const error = new Error(errors[0].message)
          error.name = 'InterruptResumeValidationError'
          Object.defineProperties(error, {
            errors: { value: errors, enumerable: true },
          })
          throw error
        },
        onError(_ctx, info) {
          onError(info.error)
        },
      })

      const chunks = await collectChunks(
        chat({
          adapter,
          messages: [],
          stream: true,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          middleware: [validation],
        }),
      )

      expect(calls).toHaveLength(0)
      expect(onError).toHaveBeenCalledTimes(1)
      expect(chunks).toEqual([
        expect.objectContaining({
          type: EventType.RUN_ERROR,
          message: errors[0].message,
          metadata: expect.objectContaining({
            tanstack: expect.objectContaining({
              interruptErrors: errors,
              threadId: 'thread-1',
              runId: 'continuation-run',
            }),
          }),
        }),
      ])
      expect(chunks[0]).not.toHaveProperty('tanstack:interruptErrors')
    })

    it('should return an async iterable that yields all adapter chunks', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Hello'),
            ev.textContent(' world!'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // The model call is an AG-UI step.
      expect(chunks.map((c) => c.type)).toEqual([
        'RUN_STARTED',
        'STEP_STARTED',
        'TEXT_MESSAGE_START',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_END',
        'STEP_FINISHED',
        'RUN_FINISHED',
      ])
    })

    it('marks the step events of a replayed stored prefix as stored too', async () => {
      // A takeover: the adapter replays the stored prefix marked, then goes
      // on live. The log already holds the STEP_STARTED that went out just
      // before the stored TEXT_MESSAGE_START, so chat() must mark its copy.
      // Middleware is where the mark is read (withSandbox drops marked chunks).
      const { adapter } = createMockAdapter({
        iterations: [
          [
            asStoredReplay(ev.runStarted()),
            asStoredReplay(ev.textStart()),
            asStoredReplay(ev.textContent('Hello')),
            ev.textContent(' world!'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })
      const stepMarks: Array<[string, boolean]> = []
      const recorder = defineChatMiddleware({
        name: 'test-step-replay-marks',
        onChunk(_ctx, value) {
          if (
            value.type === EventType.STEP_STARTED ||
            value.type === EventType.STEP_FINISHED
          ) {
            stepMarks.push([value.type, isStoredReplayChunk(value)])
          }
        },
      })

      await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Hi' }],
          middleware: [recorder],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(stepMarks).toEqual([
        ['STEP_STARTED', true],
        ['STEP_FINISHED', false],
      ])
    })

    describe('a takeover whose middleware drops the stored chunks', () => {
      /** Drops each chunk the log already holds, as withSandbox does. */
      const dropStored = defineChatMiddleware({
        name: 'test-drop-stored-replays',
        onChunk: (_ctx, value) =>
          isStoredReplayChunk(value) ? null : undefined,
      })
      const takeOver = (
        iterations: Array<Array<StreamChunk>>,
        tools: Array<Tool>,
      ) =>
        collectChunks(
          chat({
            threadId: 'thread-1',
            adapter: createMockAdapter({ iterations }).adapter,
            messages: [{ role: 'user', content: 'Hi' }],
            tools,
            middleware: [dropStored],
          }) as AsyncIterable<StreamChunk>,
        )

      it('sends no second RUN_STARTED when the log holds the first', async () => {
        const chunks = await takeOver(
          [
            [
              asStoredReplay(ev.runStarted()),
              ev.toolStart('call_1', 'echo'),
              ev.toolArgs('call_1', '{}'),
              ev.runFinished('tool_calls'),
            ],
            [ev.runStarted(), ev.textContent('Done'), ev.runFinished('stop')],
          ],
          [serverTool('echo', () => 'ok')],
        )

        expect(chunks.filter((c) => c.type === EventType.RUN_STARTED)).toEqual(
          [],
        )
      })

      it('sends the interrupt of a model call that the log holds whole', async () => {
        const chunks = await takeOver(
          [
            [
              asStoredReplay(ev.runStarted()),
              asStoredReplay(ev.toolStart('call_1', 'guarded')),
              asStoredReplay(ev.toolArgs('call_1', '{}')),
              asStoredReplay(ev.runFinished('tool_calls')),
            ],
          ],
          [{ ...serverTool('guarded', () => 'ran'), needsApproval: true }],
        )

        expect(chunks.map((c) => c.type)).toEqual([
          EventType.MESSAGES_SNAPSHOT,
          EventType.RUN_FINISHED,
        ])
        const finished = chunks.at(-1)
        expect(
          finished?.type === EventType.RUN_FINISHED &&
            finished.outcome?.type === 'interrupt'
            ? finished.outcome.interrupts.map((i) => i.id)
            : [],
        ).toEqual(['approval_call_1'])
      })

      it('sends no RUN_STARTED when the log holds the one chat() made for an adapter that sends none', async () => {
        const chunks = await takeOver(
          [
            [
              asStoredReplay(ev.toolStart('call_1', 'echo')),
              ev.toolArgs('call_1', '{}'),
              ev.runFinished('tool_calls'),
            ],
            [ev.textContent('Done'), ev.runFinished('stop')],
          ],
          [serverTool('echo', () => 'ok')],
        )

        expect(chunks.filter((c) => c.type === EventType.RUN_STARTED)).toEqual(
          [],
        )
      })
    })

    it('starts the run with a RUN_STARTED of its own when the adapter sends none', async () => {
      const { adapter } = createMockAdapter({
        iterations: [[ev.textContent('Hi'), ev.runFinished('stop')]],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          runId: 'run-1',
          adapter,
          messages: [{ role: 'user', content: 'Hello' }],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(chunks[0]).toMatchObject({
        type: EventType.RUN_STARTED,
        runId: 'run-1',
      })
      expect(
        chunks.filter((c) => c.type === EventType.RUN_STARTED),
      ).toHaveLength(1)
    })

    it('should pass messages to the adapter', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Hi'), ev.runFinished('stop')],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hello' }],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(calls).toHaveLength(1)
      expect(calls[0]!.messages).toBeDefined()
      expect((calls[0]!.messages as Array<{ role: string }>)[0]!.role).toBe(
        'user',
      )
    })

    it('should pass systemPrompts to the adapter', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hello' }],
        systemPrompts: ['You are a helpful assistant'],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(calls[0]!.systemPrompts).toEqual(['You are a helpful assistant'])
    })

    it('should pass sampling modelOptions (temperature, topP, maxTokens) to the adapter', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hello' }],
        modelOptions: {
          temperature: 0.5,
          topP: 0.9,
          maxTokens: 100,
        },
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(calls[0]!.modelOptions).toMatchObject({
        temperature: 0.5,
        topP: 0.9,
        maxTokens: 100,
      })
    })
  })

  // ==========================================================================
  // Non-streaming text (stream: false)
  // ==========================================================================
  describe('non-streaming text (stream: false)', () => {
    it('should return a ChatResult with the collected text content', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Hello'),
            ev.textContent(' world!'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const result = await chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        stream: false,
      })

      expect(result.text).toBe('Hello world!')
      expect(result.chunks.map((c) => c.type)).toEqual([
        'RUN_STARTED',
        'STEP_STARTED',
        'TEXT_MESSAGE_START',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_END',
        'STEP_FINISHED',
        'RUN_FINISHED',
      ])
    })

    it('should still execute tools under the hood when stream: false', async () => {
      const executeSpy = vi.fn().mockReturnValue({ temp: 72 })

      const { adapter } = createMockAdapter({
        iterations: [
          // First call: tool call
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'getWeather'),
            ev.toolArgs('call_1', '{"city":"NYC"}'),
            ev.runFinished('tool_calls'),
          ],
          // Second call: final text
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('72F in NYC'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const result = await chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather in NYC?' }],
        tools: [serverTool('getWeather', executeSpy)],
        stream: false,
      })

      expect(executeSpy).toHaveBeenCalledTimes(1)
      expect(result.text).toBe('72F in NYC')
      expect(result.chunks).toContainEqual(
        expect.objectContaining({
          type: 'TOOL_CALL_START',
          toolCallId: 'call_1',
        }),
      )
      expect(result.chunks).toContainEqual(
        expect.objectContaining({
          type: 'TOOL_CALL_RESULT',
          toolCallId: 'call_1',
        }),
      )
    })
  })

  // ==========================================================================
  // Server tool execution
  // ==========================================================================
  describe('server tool execution', () => {
    it('should execute server tools and yield TOOL_CALL_END with result', async () => {
      const executeSpy = vi.fn().mockReturnValue({ temp: 72 })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          // First adapter call: model requests tool
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Let me check.'),
            ev.textEnd(),
            ev.toolStart('call_1', 'getWeather'),
            ev.toolArgs('call_1', '{"city":"NYC"}'),
            ev.runFinished('tool_calls'),
          ],
          // Second adapter call: model produces final text
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('72F in NYC.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather?' }],
        tools: [serverTool('getWeather', executeSpy)],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Tool was executed
      expect(executeSpy).toHaveBeenCalledTimes(1)
      expect(executeSpy).toHaveBeenCalledWith(
        { city: 'NYC' },
        expect.objectContaining({ toolCallId: 'call_1' }),
      )

      // A TOOL_CALL_RESULT chunk with content should have been yielded
      // (TOOL_CALL_END is also emitted but `result` is stripped by strip-to-spec middleware)
      const toolResultChunks = chunks.filter(
        (c) => c.type === 'TOOL_CALL_RESULT' && 'content' in c && c.content,
      )
      expect(toolResultChunks.length).toBeGreaterThanOrEqual(1)

      // Adapter was called twice (tool call iteration + final text)
      expect(calls).toHaveLength(2)

      // Second call should have tool result in messages
      const secondCallMessages = calls[1]!.messages as Array<{ role: string }>
      const toolResultMsg = secondCallMessages.find((m) => m.role === 'tool')
      expect(toolResultMsg).toBeDefined()
    })

    it('should handle tool execution errors gracefully', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'failTool'),
            ev.toolArgs('call_1', '{}'),
            ev.toolEnd('call_1', 'failTool', { input: {} }),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Error happened.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Do something' }],
        tools: [
          serverTool('failTool', () => {
            throw new Error('Tool broke')
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Should still complete and yield the error result via TOOL_CALL_RESULT
      // (TOOL_CALL_END's `result` is stripped by strip-to-spec middleware)
      const toolResultChunks = chunks.filter(
        (c) => c.type === 'TOOL_CALL_RESULT' && 'content' in c,
      )
      expect(toolResultChunks.length).toBeGreaterThanOrEqual(1)
      // Error should be in the content
      const contentStr = (toolResultChunks[0] as any).content
      expect(contentStr).toContain('error')

      // Error state rides on TOOL_CALL_RESULT, not the END
      const toolResultErr = chunks.find(
        (c) => c.type === 'TOOL_CALL_RESULT' && c.toolCallId === 'call_1',
      )
      expect(toolResultErr).toMatchObject({
        metadata: { tanstack: { state: 'output-error' } },
      })
      expect(toolResultErr).not.toHaveProperty('state')

      // No duplicate END (#519)
      const endChunks = chunks.filter(
        (c) => c.type === 'TOOL_CALL_END' && c.toolCallId === 'call_1',
      )
      expect(endChunks).toHaveLength(1)
    })

    // #519: post-execution must not duplicate the END the adapter already streamed
    it('should emit exactly one TOOL_CALL_END per server-executed tool', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'getWeather'),
            ev.toolArgs('call_1', '{"city":"NYC"}'),
            ev.toolEnd('call_1', 'getWeather', { input: { city: 'NYC' } }),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('72F in NYC.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather?' }],
        tools: [serverTool('getWeather', () => ({ temp: 72 }))],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      const starts = chunks.filter(
        (c) => c.type === 'TOOL_CALL_START' && c.toolCallId === 'call_1',
      )
      const ends = chunks.filter(
        (c) => c.type === 'TOOL_CALL_END' && c.toolCallId === 'call_1',
      )
      const results = chunks.filter(
        (c) => c.type === 'TOOL_CALL_RESULT' && c.toolCallId === 'call_1',
      )

      // pre-fix `ends` was 2
      expect(starts).toHaveLength(1)
      expect(ends).toHaveLength(1)
      expect(results).toHaveLength(1)

      // Every END has a matching START (the verifyEvents invariant)
      const open = new Set<string>()
      for (const c of chunks) {
        if (c.type === 'TOOL_CALL_START') open.add(c.toolCallId)
        if (c.type === 'TOOL_CALL_END') {
          expect(open.has(c.toolCallId)).toBe(true)
        }
      }
    })

    // #1470: a failed tool must rebuild from history as failed, with the
    // same error text the live stream shows.
    async function failedToolHistory(end: StreamChunk, tool: Tool) {
      let saved: ReadonlyArray<ModelMessage> = []
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', tool.name),
            ev.toolArgs('call_1', '{}'),
            end,
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Done.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })
      await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Check it' }],
          tools: [tool],
          middleware: [
            defineChatMiddleware({
              name: 'capture-message-history',
              onFinish(ctx) {
                saved = ctx.messages
              },
            }),
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      return modelMessagesToUIMessages([...saved]).flatMap((m) => m.parts)
    }

    it('should keep a thrown tool error in message history', async () => {
      const parts = await failedToolHistory(
        ev.toolEnd('call_1'),
        serverTool('checkStatus', () => {
          throw new Error('Status service unavailable')
        }),
      )
      expect(parts).toContainEqual(
        expect.objectContaining({
          type: 'tool-result',
          toolCallId: 'call_1',
          state: 'error',
          error: 'Status service unavailable',
        }),
      )
    })

    it('should keep an adapter-emitted tool error text in message history', async () => {
      const parts = await failedToolHistory(
        chunk(EventType.TOOL_CALL_END, {
          toolCallId: 'call_1',
          state: 'output-error',
          result: '{"error":"Rate limited"}',
        }),
        serverTool('checkStatus', () => ({ ok: true })),
      )
      expect(parts).toContainEqual(
        expect.objectContaining({
          type: 'tool-result',
          toolCallId: 'call_1',
          state: 'error',
          error: 'Rate limited',
        }),
      )
    })

    it('matches live StreamProcessor error text after reload for an adapter JSON tool error', async () => {
      let saved: ReadonlyArray<ModelMessage> = []
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'checkStatus'),
            ev.toolArgs('call_1', '{}'),
            chunk(EventType.TOOL_CALL_END, {
              toolCallId: 'call_1',
              state: 'output-error',
              result: '{"error":"Rate limited"}',
            }),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Done.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })
      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Check it' }],
          tools: [serverTool('checkStatus', () => ({ ok: true }))],
          middleware: [
            defineChatMiddleware({
              name: 'capture-message-history',
              onFinish(ctx) {
                saved = ctx.messages
              },
            }),
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      const processor = new StreamProcessor()
      for (const item of chunks) processor.processChunk(item)
      const liveError = processor
        .getMessages()
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'tool-result')
        .find((part) => part.toolCallId === 'call_1')?.error
      const reloadedError = modelMessagesToUIMessages([...saved])
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'tool-result')
        .find((part) => part.toolCallId === 'call_1')?.error
      expect(liveError).toBe('Rate limited')
      expect(reloadedError).toBe(liveError)
    })

    it('matches live StreamProcessor error text after reload for a replaced JSON-text string error', async () => {
      let saved: ReadonlyArray<ModelMessage> = []
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'checkStatus'),
            ev.toolArgs('call_1', '{}'),
            ev.toolEnd('call_1'),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Done.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })
      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Check it' }],
          tools: [
            serverTool('checkStatus', () => {
              throw new Error('disk full while writing /var/log/huge.log')
            }),
          ],
          middleware: [
            defineChatMiddleware({
              name: 'short-errors',
              onAfterToolCall(_ctx, info) {
                return info.ok
                  ? undefined
                  : { type: 'replaceResult', result: '{"error":"disk full"}' }
              },
            }),
            defineChatMiddleware({
              name: 'capture-message-history',
              onFinish(ctx) {
                saved = ctx.messages
              },
            }),
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      const processor = new StreamProcessor()
      for (const item of chunks) processor.processChunk(item)
      const liveError = processor
        .getMessages()
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'tool-result')
        .find((part) => part.toolCallId === 'call_1')?.error
      const reloadedError = modelMessagesToUIMessages([...saved])
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'tool-result')
        .find((part) => part.toolCallId === 'call_1')?.error
      expect(liveError).toBe('{"error":"disk full"}')
      expect(reloadedError).toBe(liveError)
    })
  })

  // ==========================================================================
  // Parallel tool calls
  // ==========================================================================
  describe('parallel tool calls', () => {
    it('should execute multiple tool calls and yield all results', async () => {
      const weatherSpy = vi.fn().mockReturnValue({ temp: 72 })
      const timeSpy = vi.fn().mockReturnValue({ time: '3pm' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'getWeather', 0),
            ev.toolStart('call_2', 'getTime', 1),
            ev.toolArgs('call_1', '{"city":"NYC"}'),
            ev.toolArgs('call_2', '{"tz":"EST"}'),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('72F, 3pm EST'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather and time?' }],
        tools: [
          serverTool('getWeather', weatherSpy),
          serverTool('getTime', timeSpy),
        ],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(weatherSpy).toHaveBeenCalledTimes(1)
      expect(timeSpy).toHaveBeenCalledTimes(1)

      // Second adapter call should have both tool results
      const secondCallMessages = calls[1]!.messages as Array<{ role: string }>
      const toolResultMsgs = secondCallMessages.filter((m) => m.role === 'tool')
      expect(toolResultMsgs).toHaveLength(2)
    })
  })

  // ==========================================================================
  // Client tools (no execute)
  // ==========================================================================
  describe('client tools (no execute)', () => {
    it('emits an actionable client-tool interrupt without persistence', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'clientSearch'),
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          adapter,
          messages: [{ role: 'user', content: 'Search' }],
          tools: [clientTool('clientSearch')],
          threadId: 'thread-1',
          runId: 'interrupted-run',
        }) as AsyncIterable<StreamChunk>,
      )

      expect(chunks.some((value) => value.type === EventType.RUN_ERROR)).toBe(
        false,
      )
      expect(expectSingleRunFinished(chunks)).toMatchObject({
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_call_1',
              metadata: {
                'tanstack:interruptBinding': {
                  kind: 'client-tool-execution',
                  interruptId: 'client_tool_call_1',
                  interruptedRunId: 'interrupted-run',
                  generation: 0,
                },
              },
            },
          ],
        },
      })
    })

    it('emits ordered snapshots before canonical bound interrupts', async () => {
      const sequence: Array<string> = []
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'clientSearch'),
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Search' }],
          tools: [clientTool('clientSearch')],
          state: { screen: 'search' },
          middleware: [interruptSnapshotMiddleware(sequence)],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(sequence).toEqual(['messages', 'state'])
      expect(chunks.slice(-3).map((value) => value.type)).toEqual([
        EventType.MESSAGES_SNAPSHOT,
        EventType.STATE_SNAPSHOT,
        EventType.RUN_FINISHED,
      ])
      const terminal = expectSingleRunFinished(chunks)
      expect(terminal).toMatchObject({
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_call_1',
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'call_1',
              responseSchema: {},
            },
          ],
        },
      })
    })

    it('preserves existing message ids on the interrupt MESSAGES_SNAPSHOT', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart('stream-assistant'),
            {
              ...ev.toolStart('call_1', 'clientSearch'),
              parentMessageId: 'stream-assistant',
            },
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          runId: 'interrupt-run',
          messages: [{ id: 'user-1', role: 'user', content: 'Search' }],
          tools: [clientTool('clientSearch')],
        }) as AsyncIterable<StreamChunk>,
      )

      const snapshot = chunks.find(
        (chunk) => chunk.type === EventType.MESSAGES_SNAPSHOT,
      )
      expect(snapshot).toMatchObject({
        messages: [
          { id: 'user-1', role: 'user', content: 'Search' },
          { id: 'stream-assistant', role: 'assistant' },
        ],
      })
    })

    it('generates a snapshot id on the interrupt MESSAGES_SNAPSHOT when a message has no id', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'clientSearch'),
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          runId: 'interrupt-run',
          messages: [{ role: 'user', content: 'Search' }],
          tools: [clientTool('clientSearch')],
        }) as AsyncIterable<StreamChunk>,
      )

      const snapshot = chunks.find(
        (chunk) => chunk.type === EventType.MESSAGES_SNAPSHOT,
      )
      expect(snapshot?.messages[0]).toMatchObject({
        id: 'snapshot_interrupt-run_0',
        role: 'user',
      })
    })

    it('stores the ids that the interrupt MESSAGES_SNAPSHOT gives', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_server', 'lookup'),
            ev.toolArgs('call_server', '{}'),
            ev.toolStart('call_1', 'clientSearch'),
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })
      let storedOnInterrupt: ReadonlyArray<ModelMessage> = []

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          runId: 'interrupt-run',
          messages: [{ role: 'user', content: 'Search' }],
          tools: [
            serverTool('lookup', () => ({ ok: true })),
            clientTool('clientSearch'),
          ],
          middleware: [
            defineChatMiddleware({
              name: 'test-stored-messages',
              onChunk(ctx, chunk) {
                if (
                  chunk.type === EventType.RUN_FINISHED &&
                  chunk.outcome?.type === 'interrupt'
                ) {
                  storedOnInterrupt = ctx.messages
                }
              },
            }),
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      const snapshot = chunks.find(
        (chunk) => chunk.type === EventType.MESSAGES_SNAPSHOT,
      )
      expect(storedOnInterrupt.map((message) => message.id)).toEqual(
        snapshot?.messages.map((message) => message.id),
      )
      expect(
        storedOnInterrupt.some(
          (message) => message.role === 'tool' && message.id != null,
        ),
      ).toBe(true)
    })

    it('preserves structured-output leftover on the interrupt MESSAGES_SNAPSHOT', async () => {
      const structuredOutput = {
        type: 'structured-output' as const,
        status: 'complete' as const,
        raw: '{"name":"Ada"}',
        data: { name: 'Ada' },
        partial: { name: 'Ada' },
      }
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'clientSearch'),
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [
            {
              id: 'structured-1',
              role: 'assistant',
              content: structuredOutput.raw,
              structuredOutput,
            },
            { id: 'user-1', role: 'user', content: 'Search' },
          ],
          tools: [clientTool('clientSearch')],
        }) as AsyncIterable<StreamChunk>,
      )

      const snapshot = chunks.find(
        (chunk) => chunk.type === EventType.MESSAGES_SNAPSHOT,
      )
      expect(snapshot).toMatchObject({
        messages: expect.arrayContaining([
          expect.objectContaining({
            id: 'structured-1',
            role: 'assistant',
            content: '{"name":"Ada"}',
          }),
        ]),
      })
      expect(snapshot?.messages.some((message) => 'parts' in message)).toBe(
        false,
      )
    })

    it('preserves thinking on the interrupt MESSAGES_SNAPSHOT as reasoning fan-out', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.stepStarted('think-1'),
            chunk(EventType.REASONING_MESSAGE_CONTENT, {
              messageId: 'reasoning-1',
              delta: 'Need to search.',
            }),
            {
              ...ev.toolStart('call_1', 'clientSearch'),
              parentMessageId: 'stream-assistant',
            },
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ id: 'user-1', role: 'user', content: 'Search' }],
          tools: [clientTool('clientSearch')],
        }) as AsyncIterable<StreamChunk>,
      )

      const snapshot = chunks.find(
        (chunk) => chunk.type === EventType.MESSAGES_SNAPSHOT,
      )
      expect(snapshot).toMatchObject({
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: 'reasoning',
            content: 'Need to search.',
          }),
          expect.objectContaining({
            id: 'stream-assistant',
            role: 'assistant',
            toolCalls: [
              {
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'clientSearch',
                  arguments: '{"query":"test"}',
                },
              },
            ],
          }),
        ]),
      })
      expect(snapshot?.messages.some((message) => 'parts' in message)).toBe(
        false,
      )
    })

    it('should yield an interrupt outcome for client tools', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'clientSearch'),
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Search for test' }],
        tools: [clientTool('clientSearch')],
        middleware: [interruptSnapshotMiddleware()],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      const runFinished = expectSingleRunFinished(chunks)
      expect(runFinished).toMatchObject({
        type: 'RUN_FINISHED',
        metadata: { tanstack: { finishReason: 'tool_calls' } },
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_call_1',
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'call_1',
              metadata: {
                kind: 'client_tool',
                toolName: 'clientSearch',
                input: { query: 'test' },
              },
            },
          ],
        },
      })
    })

    it('should not run streaming structured-output finalization after a client-tool interrupt', async () => {
      const structuredOutputSpy = vi.fn().mockResolvedValue({
        data: { status: 'done' },
        rawText: '{"status":"done"}',
      })
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'clientSearch'),
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
        structuredOutput: structuredOutputSpy,
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Search for test' }],
        tools: [clientTool('clientSearch')],
        outputSchema: {
          type: 'object',
          properties: { status: { type: 'string' } },
          required: ['status'],
        },
        stream: true,
        middleware: [interruptSnapshotMiddleware()],
      })

      const chunks = await collectChunks(stream)

      expect(structuredOutputSpy).not.toHaveBeenCalled()

      const runFinished = expectSingleRunFinished(chunks)
      expect(runFinished.outcome?.type).toBe('interrupt')

      const interruptTerminalIndex = chunks.indexOf(runFinished)
      const chunksAfterInterrupt = chunks.slice(interruptTerminalIndex + 1)
      expect(
        chunksAfterInterrupt.some(
          (chunk) =>
            chunk.type === EventType.CUSTOM &&
            (chunk as { name?: string }).name === 'structured-output.complete',
        ),
      ).toBe(false)
      expect(
        chunksAfterInterrupt.some(
          (chunk) =>
            chunk.type === EventType.CUSTOM &&
            (chunk as { name?: string }).name === 'structured-output.start',
        ),
      ).toBe(false)
      expect(
        chunksAfterInterrupt.some(
          (chunk) =>
            chunk.type === EventType.RUN_STARTED ||
            chunk.type === EventType.RUN_FINISHED,
        ),
      ).toBe(false)
    })
  })

  // ==========================================================================
  // Mixed server + client tools (regression: server results were dropped)
  // ==========================================================================
  describe('mixed server + client tools', () => {
    it('processToolCalls: emits server tool result before waiting for client tool', async () => {
      const searchExecute = vi.fn().mockReturnValue({ results: ['a', 'b'] })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_server', 'searchTools'),
            ev.toolArgs('call_server', '{"query":"hello"}'),
            ev.toolStart('call_client', 'showNotification'),
            ev.toolArgs('call_client', '{"message":"done"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Search and notify' }],
        tools: [
          serverTool('searchTools', searchExecute),
          clientTool('showNotification'),
        ],
        middleware: [interruptSnapshotMiddleware()],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Server tool should have executed
      expect(searchExecute).toHaveBeenCalledTimes(1)

      // TOOL_CALL_RESULT with content should be emitted for the server tool
      // (TOOL_CALL_END is also emitted but `result` is stripped by strip-to-spec middleware)
      const toolResultChunks = chunks.filter(
        (c) =>
          c.type === 'TOOL_CALL_RESULT' && 'content' in c && (c as any).content,
      )
      expect(toolResultChunks).toHaveLength(1)

      const toolResultIndex = chunks.findIndex(
        (c) =>
          c.type === 'TOOL_CALL_RESULT' && 'content' in c && (c as any).content,
      )
      const runFinished = expectSingleRunFinished(chunks)
      const runFinishedIndex = chunks.indexOf(runFinished)
      expect(runFinishedIndex).toBeGreaterThan(toolResultIndex)
      expect(runFinished).toMatchObject({
        type: 'RUN_FINISHED',
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'call_client',
              metadata: {
                kind: 'client_tool',
                toolName: 'showNotification',
                input: { message: 'done' },
              },
            },
          ],
        },
      })
      expect(
        chunks.some(
          (c) =>
            c.type === 'CUSTOM' && (c as any).name === 'tool-input-available',
        ),
      ).toBe(false)

      // Adapter called once (waiting for client result, not looping)
      expect(calls).toHaveLength(1)
    })

    it('checkForPendingToolCalls: emits server result before waiting for pending client tool', async () => {
      const weatherExecute = vi.fn().mockReturnValue({ temp: 72 })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          // This should NOT be called because we're still waiting for the client tool
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Weather and notify?' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call_server',
                type: 'function' as const,
                function: { name: 'getWeather', arguments: '{"city":"NYC"}' },
              },
              {
                id: 'call_client',
                type: 'function' as const,
                function: {
                  name: 'showNotification',
                  arguments: '{"message":"done"}',
                },
              },
            ],
          },
          // No tool result messages -> both are pending
        ],
        tools: [
          serverTool('getWeather', weatherExecute),
          clientTool('showNotification'),
        ],
        middleware: [interruptSnapshotMiddleware()],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Server tool should have executed
      expect(weatherExecute).toHaveBeenCalledTimes(1)

      // TOOL_CALL_RESULT with content should be emitted for the server tool
      // (TOOL_CALL_END is also emitted but `result` is stripped by strip-to-spec middleware)
      const toolResultChunks = chunks.filter(
        (c) =>
          c.type === 'TOOL_CALL_RESULT' && 'content' in c && (c as any).content,
      )
      expect(toolResultChunks).toHaveLength(1)

      const toolResultIndex = chunks.findIndex(
        (c) =>
          c.type === 'TOOL_CALL_RESULT' && 'content' in c && (c as any).content,
      )
      const runFinished = expectSingleRunFinished(chunks)
      const runFinishedIndex = chunks.indexOf(runFinished)
      expect(runFinishedIndex).toBeGreaterThan(toolResultIndex)
      expect(runFinished).toMatchObject({
        type: 'RUN_FINISHED',
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'call_client',
              metadata: {
                kind: 'client_tool',
                toolName: 'showNotification',
                input: { message: 'done' },
              },
            },
          ],
        },
      })
      expect(
        chunks.some(
          (c) =>
            c.type === 'CUSTOM' && (c as any).name === 'tool-input-available',
        ),
      ).toBe(false)

      // Adapter should NOT be called (still waiting for client result)
      expect(calls).toHaveLength(0)
    })
  })

  // ==========================================================================
  // Approval flow
  // ==========================================================================
  describe('approval flow', () => {
    it('applies approved argument edits and emits only a result for a resumed tool call', async () => {
      const execute = vi.fn().mockImplementation((input) => input)
      const { adapter } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Change it' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'dangerousTool',
                  arguments: '{"action":"original"}',
                },
              },
            ],
          },
        ],
        tools: [
          {
            ...serverTool('dangerousTool', execute),
            needsApproval: true,
            inputSchema: {
              type: 'object',
              properties: { action: { type: 'string' } },
              required: ['action'],
            },
          },
        ],
        middleware: [
          interruptSnapshotMiddleware(),
          resumeStateMiddleware({
            approvals: new Map([
              ['call_1', { approved: true, editedArgs: { action: 'edited' } }],
            ]),
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      expect(execute).toHaveBeenCalledWith(
        { action: 'edited' },
        expect.any(Object),
      )
      expect(
        chunks
          .filter(
            (value) => 'toolCallId' in value && value.toolCallId === 'call_1',
          )
          .map((value) => value.type),
      ).toEqual([EventType.TOOL_CALL_RESULT])
    })

    it('should end with an interrupt outcome for tools with needsApproval without persistence', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'dangerousTool'),
            ev.toolArgs('call_1', '{"action":"delete"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const stream = chat({
        adapter,
        messages: [{ role: 'user', content: 'Delete something' }],
        threadId: 'thread-1',
        runId: 'interrupted-run',
        tools: [serverTool('dangerousTool', () => ({ ok: true }))].map((t) => ({
          ...t,
          needsApproval: true,
        })),
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      const runFinished = expectSingleRunFinished(chunks)
      expect(runFinished).toBeDefined()
      expect(runFinished).toMatchObject({
        type: 'RUN_FINISHED',
        metadata: { tanstack: { finishReason: 'tool_calls' } },
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'approval_call_1',
              reason: 'tool_call',
              message: 'Approval required to run dangerousTool',
              toolCallId: 'call_1',
              responseSchema: { oneOf: expect.any(Array) },
              metadata: {
                kind: 'approval',
                toolName: 'dangerousTool',
                input: { action: 'delete' },
                'tanstack:interruptBinding': {
                  kind: 'tool-approval',
                  interruptId: 'approval_call_1',
                  interruptedRunId: 'interrupted-run',
                  generation: 0,
                },
              },
            },
          ],
        },
      })

      expect(
        chunks.some(
          (c) =>
            c.type === 'CUSTOM' && (c as any).name === 'approval-requested',
        ),
      ).toBe(false)
    })

    it('stores the result of an approved call after the results that came before it', async () => {
      const fake = fakeText()
      fake.setResponses([
        {
          toolCalls: [
            { id: 'call_server', name: 'getWeather' },
            { id: 'call_gate', name: 'dangerousTool' },
          ],
        },
        { text: 'Done.' },
      ])
      const processor = new StreamProcessor()
      processor.addUserMessage('Check, then delete', 'user-1')
      let stored: Array<ModelMessage> = []
      const request = async (options: {
        runId: string
        parentRunId?: string
        resume?: Array<RunAgentResumeItem>
      }) => {
        const chunks = await collectChunks(
          chat({
            adapter: fake,
            threadId: 'thread-1',
            messages: processor.getMessages(),
            tools: [
              serverTool('getWeather', () => 'sunny'),
              {
                ...serverTool('dangerousTool', () => 'deleted'),
                needsApproval: true,
              },
            ],
            middleware: [
              {
                name: 'capture',
                onFinish(ctx) {
                  stored = [...ctx.messages]
                },
              },
            ],
            ...options,
          }) as AsyncIterable<StreamChunk>,
        )
        for (const chunk of chunks) processor.processChunk(chunk)
        processor.finalizeStream()
        return chunks
      }

      await request({ runId: 'run-1' })
      processor.addToolApprovalResponse('approval_call_gate', true)
      const resumed = await request({
        runId: 'run-2',
        parentRunId: 'run-1',
        resume: [
          {
            interruptId: 'approval_call_gate',
            status: 'resolved',
            payload: true,
          },
        ],
      })

      const results = resumed.flatMap((chunk) =>
        chunk.type === EventType.TOOL_CALL_RESULT ? [chunk.toolCallId] : [],
      )
      expect(results).toEqual(['call_server', 'call_gate'])
      expect(
        stored.flatMap((message) =>
          message.role === 'tool' ? [message.toolCallId] : [],
        ),
      ).toEqual(['call_server', 'call_gate'])
    })

    it('writes the denied result when the chat alone carries the denial', async () => {
      const execute = vi.fn(() => 'ran')
      const { adapter } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      let stored: Array<ModelMessage> = []
      const chunks = await collectChunks(
        chat({
          adapter,
          threadId: 'thread-1',
          messages: [
            {
              id: 'user-1',
              role: 'user',
              parts: [{ type: 'text', content: 'Delete something' }],
            },
            {
              id: 'assistant-1',
              role: 'assistant',
              parts: [
                {
                  type: 'tool-call',
                  id: 'call_1',
                  name: 'dangerousTool',
                  arguments: '{}',
                  input: {},
                  state: 'approval-responded',
                  approval: {
                    id: 'approval_call_1',
                    needsApproval: true,
                    approved: false,
                  },
                },
              ],
            },
          ],
          tools: [
            { ...serverTool('dangerousTool', execute), needsApproval: true },
          ],
          middleware: [
            {
              name: 'capture',
              onFinish(ctx) {
                stored = [...ctx.messages]
              },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      const denial = JSON.stringify({ error: 'User declined tool execution' })
      expect(execute).not.toHaveBeenCalled()
      expect(
        chunks.filter((chunk) => chunk.type === EventType.TOOL_CALL_RESULT),
      ).toEqual([
        expect.objectContaining({ toolCallId: 'call_1', content: denial }),
      ])
      expect(stored.filter((message) => message.role === 'tool')).toEqual([
        {
          role: 'tool',
          toolCallId: 'call_1',
          content: denial,
          error: 'User declined tool execution',
          metadata: {
            tanstack: {
              toolResultOutcome: 'denied',
              approval: { id: 'approval_call_1', approved: false },
            },
          },
        },
      ])
    })

    it.each([
      [
        'approved',
        { status: 'resolved', payload: true },
        { id: 'approval_call_1', approved: true },
      ],
      [
        'denied',
        { status: 'resolved', payload: false },
        { id: 'approval_call_1', approved: false },
      ],
      ['cancelled', { status: 'cancelled' }, { id: 'approval_call_1' }],
    ] as const)(
      'stores the %s approval on the tool row',
      async (_decision, answer, approval) => {
        const { adapter } = createMockAdapter({
          iterations: [[ev.runStarted(), ev.runFinished('stop')]],
        })
        let stored: Array<ModelMessage> = []
        await collectChunks(
          chat({
            adapter,
            threadId: 'thread-1',
            runId: 'continuation-run',
            parentRunId: 'interrupted-run',
            messages: [
              {
                id: 'user-1',
                role: 'user',
                parts: [{ type: 'text', content: 'Delete something' }],
              },
              {
                id: 'assistant-1',
                role: 'assistant',
                parts: [
                  {
                    type: 'tool-call',
                    id: 'call_1',
                    name: 'dangerousTool',
                    arguments: '{}',
                    input: {},
                    state: 'approval-requested',
                    approval: { id: 'approval_call_1', needsApproval: true },
                  },
                ],
              },
            ],
            tools: [
              {
                ...serverTool('dangerousTool', () => 'done'),
                needsApproval: true,
              },
            ],
            resume: [{ interruptId: 'approval_call_1', ...answer }],
            middleware: [
              {
                name: 'capture',
                onFinish(ctx) {
                  stored = [...ctx.messages]
                },
              },
            ],
          }) as AsyncIterable<StreamChunk>,
        )

        const toolRow = stored.find((message) => message.role === 'tool')
        expect(toolRow?.metadata?.tanstack?.approval).toEqual(approval)
      },
    )

    it('resumes an ephemeral approval from an approval-requested UIMessage tool call', async () => {
      const execute = vi.fn().mockReturnValue({ ok: true })
      const { adapter } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const messages: Array<UIMessage> = [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Delete something' }],
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-call',
              id: 'call_1',
              name: 'dangerousTool',
              arguments: '{"action":"delete"}',
              input: { action: 'delete' },
              state: 'approval-requested',
              approval: {
                id: 'approval_call_1',
                needsApproval: true,
              },
            },
          ],
        },
      ]

      const chunks = await collectChunks(
        chat({
          adapter,
          messages,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          tools: [
            {
              ...serverTool('dangerousTool', execute),
              needsApproval: true,
              inputSchema: {
                type: 'object',
                properties: { action: { type: 'string' } },
                required: ['action'],
                additionalProperties: false,
              },
            },
          ],
          resume: [
            {
              interruptId: 'approval_call_1',
              status: 'resolved',
              payload: true,
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(execute).toHaveBeenCalledWith(
        { action: 'delete' },
        expect.any(Object),
      )
      expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
        false,
      )
      expect(
        tanstackMetadata(expectSingleRunFinished(chunks))?.finishReason,
      ).toBe('stop')
    })

    // Regression: a DENIED approval writes a final tool result into history, so
    // the tool call reads as completed and dropped out of the reconstructed
    // pending set, while the resume batch still references its `approval_` id.
    // That surfaced as `unknown-interrupt`. Ephemeral resume must recover the
    // denied call from history so the batch validates and the tool is skipped.
    it('resumes an ephemeral denial even when the denied call already has a result in history', async () => {
      const execute = vi.fn().mockReturnValue({ ok: true })
      const { adapter } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })

      const chunks = await collectChunks(
        chat({
          adapter,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          messages: [
            { role: 'user', content: 'Delete something' },
            {
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'dangerousTool',
                    arguments: '{"action":"delete"}',
                  },
                },
              ],
            },
            // The client finalized the denial in history before resuming.
            {
              role: 'tool',
              toolCallId: 'call_1',
              content: JSON.stringify({
                error: 'User declined tool execution',
              }),
            },
          ],
          tools: [
            {
              ...serverTool('dangerousTool', execute),
              needsApproval: true,
              inputSchema: {
                type: 'object',
                properties: { action: { type: 'string' } },
                required: ['action'],
                additionalProperties: false,
              },
            },
          ],
          resume: [
            {
              interruptId: 'approval_call_1',
              status: 'resolved',
              payload: false,
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
        false,
      )
      // Denied: the tool must not run.
      expect(execute).not.toHaveBeenCalled()
      expect(
        tanstackMetadata(expectSingleRunFinished(chunks))?.finishReason,
      ).toBe('stop')
    })

    it('validates an entire ephemeral batch before executing any tool', async () => {
      const beforeTool = vi.fn()
      const firstExecute = vi.fn().mockReturnValue({ ok: true })
      const secondExecute = vi.fn().mockReturnValue({ ok: true })
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      // Reject the malformed decision before tool middleware or execution.
      const inputSchema = z.object({ action: z.string() })

      const chunks = await collectChunks(
        chat({
          adapter,
          middleware: [{ name: 'batch-check', onBeforeToolCall: beforeTool }],
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          messages: [
            { role: 'user', content: 'Do both' },
            {
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'firstTool',
                    arguments: '{"action":"one"}',
                  },
                },
                {
                  id: 'call_2',
                  type: 'function',
                  function: {
                    name: 'secondTool',
                    arguments: '{"action":"two"}',
                  },
                },
              ],
            },
          ],
          tools: [
            {
              ...serverTool('firstTool', firstExecute),
              needsApproval: true,
              inputSchema,
            },
            {
              ...serverTool('secondTool', secondExecute),
              needsApproval: true,
              inputSchema,
            },
          ],
          resume: [
            {
              interruptId: 'approval_call_1',
              status: 'resolved',
              payload: {
                approved: true,
                editedArgs: { action: 'first-edit' },
              },
            },
            {
              interruptId: 'approval_call_2',
              status: 'resolved',
              payload: {
                approved: 'yes',
                editedArgs: { action: 'second-edit' },
              },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(beforeTool).not.toHaveBeenCalled()
      expect(firstExecute).not.toHaveBeenCalled()
      expect(secondExecute).not.toHaveBeenCalled()
      expect(calls).toHaveLength(0)
      expect(chunks).toEqual([
        expect.objectContaining({
          type: EventType.RUN_ERROR,
          metadata: expect.objectContaining({
            tanstack: expect.objectContaining({
              interruptErrors: expect.arrayContaining([
                expect.objectContaining({
                  interruptId: 'approval_call_2',
                  code: 'invalid-payload',
                }),
                expect.objectContaining({
                  scope: 'batch',
                  code: 'item-validation-failed',
                }),
              ]),
            }),
          }),
        }),
      ])
      expect(chunks[0]).not.toHaveProperty('tanstack:interruptErrors')
    })

    it('translates ephemeral approve, reject, cancel, edits, and payloads before continuing', async () => {
      const approvedExecute = vi.fn().mockImplementation((input) => input)
      const rejectedExecute = vi.fn()
      const cancelledExecute = vi.fn()
      const { adapter } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const inputSchema = {
        type: 'object',
        properties: { action: { type: 'string' } },
        required: ['action'],
        additionalProperties: false,
      }
      const approvalSchema = {
        approve: {
          type: 'object',
          properties: { note: { type: 'string' } },
          required: ['note'],
          additionalProperties: false,
        },
        reject: {
          type: 'object',
          properties: { reason: { type: 'string' } },
          required: ['reason'],
          additionalProperties: false,
        },
      }

      const chunks = await collectChunks(
        chat({
          adapter,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          messages: [
            { role: 'user', content: 'Do all' },
            {
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call_approve',
                  type: 'function',
                  function: {
                    name: 'approvedTool',
                    arguments: '{"action":"original"}',
                  },
                },
                {
                  id: 'call_reject',
                  type: 'function',
                  function: {
                    name: 'rejectedTool',
                    arguments: '{"action":"reject"}',
                  },
                },
                {
                  id: 'call_cancel',
                  type: 'function',
                  function: {
                    name: 'cancelledTool',
                    arguments: '{"action":"cancel"}',
                  },
                },
              ],
            },
          ],
          tools: [
            {
              ...serverTool('approvedTool', approvedExecute),
              needsApproval: true,
              inputSchema,
              approvalSchema,
            },
            {
              ...serverTool('rejectedTool', rejectedExecute),
              needsApproval: true,
              inputSchema,
              approvalSchema,
            },
            {
              ...serverTool('cancelledTool', cancelledExecute),
              needsApproval: true,
              inputSchema,
              approvalSchema,
            },
          ],
          resume: [
            {
              interruptId: 'approval_call_approve',
              status: 'resolved',
              payload: {
                approved: true,
                editedArgs: { action: 'edited' },
                payload: { note: 'reviewed' },
              },
            },
            {
              interruptId: 'approval_call_reject',
              status: 'resolved',
              payload: {
                approved: false,
                payload: { reason: 'unsafe' },
              },
            },
            {
              interruptId: 'approval_call_cancel',
              status: 'cancelled',
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
        false,
      )
      expect(approvedExecute).toHaveBeenCalledWith(
        { action: 'edited' },
        expect.any(Object),
      )
      expect(rejectedExecute).not.toHaveBeenCalled()
      expect(cancelledExecute).not.toHaveBeenCalled()
      expect(chunks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: 'call_approve',
            content: JSON.stringify({ action: 'edited' }),
          }),
          expect.objectContaining({
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: 'call_reject',
            content: JSON.stringify({ reason: 'unsafe' }),
            metadata: {
              tanstack: {
                state: 'output-error',
                toolResultOutcome: 'denied',
                approval: { id: 'approval_call_reject', approved: false },
              },
            },
          }),
          expect.objectContaining({
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: 'call_cancel',
            metadata: {
              tanstack: {
                state: 'output-error',
                toolResultOutcome: 'cancelled',
                approval: { id: 'approval_call_cancel' },
              },
            },
          }),
        ]),
      )
    })

    it('emits a denied result when an ephemeral resume includes its approval placeholder', async () => {
      const execute = vi.fn()
      const preservedCreatedAt = new Date('2026-09-17T00:00:00.000Z')
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.runFinished('stop')],
          [ev.runStarted(), ev.runFinished('stop')],
        ],
      })

      const chunks = await collectChunks(
        chat({
          adapter,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          messages: [
            { role: 'user', content: 'Do it' },
            {
              role: 'assistant',
              content: null,
              toolCalls: [
                {
                  id: 'call_denied',
                  type: 'function',
                  function: { name: 'deleteData', arguments: '{}' },
                },
              ],
            },
            {
              id: 'stale-denial',
              name: 'deleteData',
              createdAt: preservedCreatedAt,
              error: 'legacy denial',
              role: 'tool',
              content: JSON.stringify({
                approved: false,
                message: 'User denied this action',
              }),
              toolCallId: 'call_denied',
              metadata: {
                traceId: 'keep-me',
                tanstack: { source: 'persisted-result' },
              },
            },
            {
              role: 'tool',
              content: JSON.stringify({ duplicate: true }),
              toolCallId: 'call_denied',
            },
          ],
          tools: [
            { ...serverTool('deleteData', execute), needsApproval: true },
          ],
          resume: [
            {
              interruptId: 'approval_call_denied',
              status: 'resolved',
              payload: { approved: false },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(execute).not.toHaveBeenCalled()
      expect(chunks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: 'call_denied',
            content: JSON.stringify({ error: 'User declined tool execution' }),
            metadata: {
              tanstack: {
                state: 'output-error',
                toolResultOutcome: 'denied',
                approval: { id: 'approval_call_denied', approved: false },
              },
            },
          }),
        ]),
      )

      const followUpMessages = calls.at(-1)?.messages as
        | Array<{
            role: string
            toolCallId?: string
            content?: unknown
            id?: string
            name?: string
            createdAt?: Date
            error?: string
            metadata?: unknown
          }>
        | undefined
      const deniedMessage = followUpMessages?.find(
        (message) =>
          message.role === 'tool' && message.toolCallId === 'call_denied',
      )
      expect(
        followUpMessages?.filter(
          (message) =>
            message.role === 'tool' && message.toolCallId === 'call_denied',
        ),
      ).toHaveLength(1)
      expect(deniedMessage).toMatchObject({
        id: 'stale-denial',
        name: 'deleteData',
        createdAt: preservedCreatedAt,
        // The new denial's error text replaces the stale one (#1471).
        error: 'User declined tool execution',
        content: JSON.stringify({ error: 'User declined tool execution' }),
        metadata: {
          traceId: 'keep-me',
          tanstack: {
            source: 'persisted-result',
            toolResultOutcome: 'denied',
          },
        },
      })
    })

    it('does not copy placeholder fields into an approved tool result', async () => {
      const execute = vi.fn(() => ({ ok: true }))
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })

      await collectChunks(
        chat({
          adapter,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          messages: [
            { role: 'user', content: 'Do it' },
            {
              role: 'assistant',
              content: null,
              toolCalls: [
                {
                  id: 'call_ok',
                  type: 'function',
                  function: { name: 'deleteData', arguments: '{}' },
                },
              ],
            },
            {
              id: 'placeholder-id',
              name: 'deleteData',
              role: 'tool',
              // The reply the approval flow writes, stored without the mark.
              content: JSON.stringify({
                approved: true,
                pendingExecution: true,
                message: 'User approved this action',
              }),
              toolCallId: 'call_ok',
              metadata: { placeholder: true },
            },
          ],
          tools: [
            { ...serverTool('deleteData', execute), needsApproval: true },
          ],
          resume: [
            {
              interruptId: 'approval_call_ok',
              status: 'resolved',
              payload: { approved: true },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(execute).toHaveBeenCalledTimes(1)
      const toolMessages = calls
        .at(-1)
        ?.messages.filter(
          (message) =>
            message.role === 'tool' && message.toolCallId === 'call_ok',
        )
      expect(toolMessages).toEqual([
        {
          role: 'tool',
          content: JSON.stringify({ ok: true }),
          toolCallId: 'call_ok',
          metadata: {
            tanstack: { approval: { id: 'approval_call_ok', approved: true } },
          },
        },
      ])
    })

    it('preserves a denied result when a generic interrupt also requests tool cancellation', async () => {
      const review = defineInterrupt({
        id: 'cancel-after-denial',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const execute = vi.fn(() => ({ ok: true }))
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_denied', 'deleteData'),
            ev.toolArgs('call_denied', '{}'),
            ev.toolEnd('call_denied', 'deleteData', { input: {} }),
            ev.runFinished('tool_calls'),
          ],
          [ev.runStarted(), ev.runFinished('stop')],
        ],
      })
      const middleware = defineChatMiddleware({
        onInterruptBoundary(ctx) {
          if (ctx.parentRunId || ctx.phase !== 'beforeTools') return
          return {
            interrupts: [
              review.interrupt({
                key: 'cancel',
                reason: 'review',
                message: 'Cancel remaining tools?',
              }),
            ],
          }
        },
        onInterruptResolution(_ctx, resolutions) {
          if (
            resolutions
              .for(review)
              .some((resolution) => resolution.status === 'cancelled')
          ) {
            return { toolResume: 'cancel' }
          }
          return { toolResume: 'continue' }
        },
      })

      const first = await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [middleware],
          messages: [{ role: 'user', content: 'Delete it' }],
          tools: [
            { ...serverTool('deleteData', execute), needsApproval: true },
          ],
          threadId: 'thread-denial-cancel',
          runId: 'run-denial-cancel',
        }) as AsyncIterable<StreamChunk>,
      )
      const paused = expectSingleRunFinished(first).outcome
      if (paused?.type !== 'interrupt') {
        throw new Error('Expected a generic interrupt')
      }
      const generic = paused.interrupts.find(
        (interrupt) => interrupt.reason === 'review',
      )
      if (!generic) {
        throw new Error('Expected generic interrupt descriptor')
      }
      const continuation = genericInterruptContinuationFromDescriptor(generic)
      if (!continuation) {
        throw new Error('Expected generic continuation metadata')
      }

      const resumed = await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [
            middleware,
            resumeStateMiddleware({
              approvals: new Map([['approval_call_denied', false]]),
            }),
          ],
          messages: [
            { role: 'user', content: 'Delete it' },
            {
              role: 'assistant',
              content: null,
              toolCalls: [
                {
                  id: 'call_denied',
                  type: 'function',
                  function: { name: 'deleteData', arguments: '{}' },
                },
              ],
            },
            {
              role: 'tool',
              content: JSON.stringify({
                approved: false,
                message: 'User denied this action',
              }),
              toolCallId: 'call_denied',
            },
          ],
          tools: [
            { ...serverTool('deleteData', execute), needsApproval: true },
          ],
          threadId: 'thread-denial-cancel',
          runId: 'run-denial-cancel-resume',
          parentRunId: 'run-denial-cancel',
          resume: [
            {
              interruptId: 'approval_call_denied',
              status: 'resolved',
              payload: { approved: false },
            },
            {
              interruptId: generic.id,
              status: 'cancelled',
              metadata: wrapGenericInterruptContinuation(continuation),
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(execute).not.toHaveBeenCalled()
      expect(resumed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: 'call_denied',
            content: JSON.stringify({ error: 'User declined tool execution' }),
            metadata: {
              tanstack: {
                state: 'output-error',
                toolResultOutcome: 'denied',
                approval: { id: 'approval_call_denied', approved: false },
              },
            },
          }),
        ]),
      )
      const followUpMessages = calls
        .at(-1)
        ?.messages.filter(
          (message) =>
            message.role === 'tool' && message.toolCallId === 'call_denied',
        )
      expect(followUpMessages).toHaveLength(1)
      expect(followUpMessages?.[0]).toMatchObject({
        content: JSON.stringify({ error: 'User declined tool execution' }),
        metadata: { tanstack: { toolResultOutcome: 'denied' } },
      })
    })

    it('translates a validated ephemeral client-tool output', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const outputSchema = {
        type: 'object',
        properties: { result: { type: 'string' } },
        required: ['result'],
        additionalProperties: false,
      }

      const chunks = await collectChunks(
        chat({
          adapter,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          messages: [
            { role: 'user', content: 'Search' },
            {
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call_search',
                  type: 'function',
                  function: {
                    name: 'clientSearch',
                    arguments: '{"query":"test"}',
                  },
                },
              ],
            },
          ],
          tools: [
            {
              ...clientTool('clientSearch'),
              outputSchema,
            },
          ],
          resume: [
            {
              interruptId: 'client_tool_call_search',
              status: 'resolved',
              payload: { result: 'found' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
        false,
      )
      expect(calls).toHaveLength(1)
      expect(calls[0]!.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'tool',
            toolCallId: 'call_search',
            content: JSON.stringify({ result: 'found' }),
          }),
        ]),
      )
    })

    it('accepts ephemeral client-tool resume when the client already wrote the tool result into history', async () => {
      // Mirrors the UI path: addToolResult updates messages before resume is
      // submitted. Reconstruction must still treat the client_tool_* resume
      // entry as resolving that tool call.
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const outputSchema = {
        type: 'object',
        properties: { browserValue: { type: 'string' } },
        required: ['browserValue'],
        additionalProperties: false,
      }

      const chunks = await collectChunks(
        chat({
          adapter,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          messages: [
            { role: 'user', content: 'Read browser' },
            {
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'clientSearch',
                    arguments: '{"key":"manual-lab"}',
                  },
                },
              ],
            },
            {
              role: 'tool',
              toolCallId: 'call_1',
              content: JSON.stringify({
                browserValue: 'sensor-reading-for-manual-lab',
              }),
            },
          ],
          tools: [
            {
              ...clientTool('clientSearch'),
              outputSchema,
            },
          ],
          resume: [
            {
              interruptId: 'client_tool_call_1',
              status: 'resolved',
              payload: { browserValue: 'sensor-reading-for-manual-lab' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
        false,
      )
      expect(calls).toHaveLength(1)
    })

    it('continues an approved client tool through its client-execution interrupt', async () => {
      const tool = {
        ...clientTool('clientDanger', { needsApproval: true }),
        outputSchema: {
          type: 'object',
          properties: { result: { type: 'string' } },
          required: ['result'],
          additionalProperties: false,
        },
      }
      const history = [
        { role: 'user' as const, content: 'Run it' },
        {
          role: 'assistant' as const,
          content: '',
          toolCalls: [
            {
              id: 'call_client',
              type: 'function' as const,
              function: { name: 'clientDanger', arguments: '{}' },
            },
          ],
        },
      ]

      const approvalAdapter = createMockAdapter({ iterations: [] })
      const approvalChunks = await collectChunks(
        chat({
          adapter: approvalAdapter.adapter,
          messages: history,
          tools: [tool],
          threadId: 'thread-1',
          runId: 'approval-continuation',
          parentRunId: 'approval-run',
          resume: [
            {
              interruptId: 'approval_call_client',
              status: 'resolved',
              payload: true,
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      expect(expectSingleRunFinished(approvalChunks)).toMatchObject({
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_call_client',
              reason: 'tanstack:client_tool_execution',
            },
          ],
        },
      })

      const outputAdapter = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const outputChunks = await collectChunks(
        chat({
          adapter: outputAdapter.adapter,
          messages: history,
          tools: [tool],
          threadId: 'thread-1',
          runId: 'output-continuation',
          parentRunId: 'approval-continuation',
          resume: [
            {
              interruptId: 'client_tool_call_client',
              status: 'resolved',
              payload: { result: 'done' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(
        outputChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(outputAdapter.calls).toHaveLength(1)
      expect(outputAdapter.calls[0]!.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'tool',
            toolCallId: 'call_client',
            content: JSON.stringify({ result: 'done' }),
          }),
        ]),
      )
    })

    it('reconstructs a mixed approval and plain client-tool batch atomically', async () => {
      const approvedExecute = vi.fn().mockReturnValue({ approved: true })
      const history = [
        { role: 'user' as const, content: 'Run both' },
        {
          role: 'assistant' as const,
          content: '',
          toolCalls: [
            {
              id: 'call_approval',
              type: 'function' as const,
              function: { name: 'approvedTool', arguments: '{}' },
            },
            {
              id: 'call_client',
              type: 'function' as const,
              function: { name: 'plainClient', arguments: '{}' },
            },
          ],
        },
      ]
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })

      const chunks = await collectChunks(
        chat({
          adapter,
          messages: history,
          tools: [
            {
              ...serverTool('approvedTool', approvedExecute),
              needsApproval: true,
            },
            clientTool('plainClient'),
          ],
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          resume: [
            {
              interruptId: 'approval_call_approval',
              status: 'resolved',
              payload: true,
            },
            {
              interruptId: 'client_tool_call_client',
              status: 'resolved',
              payload: { result: 'done' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
        false,
      )
      expect(approvedExecute).toHaveBeenCalledTimes(1)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'tool',
            toolCallId: 'call_approval',
          }),
          expect.objectContaining({
            role: 'tool',
            toolCallId: 'call_client',
            content: JSON.stringify({ result: 'done' }),
          }),
        ]),
      )
    })

    it('rejects an incomplete mixed approval and plain client-tool resume before execution', async () => {
      const approvedExecute = vi.fn().mockReturnValue({ approved: true })
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })

      const chunks = await collectChunks(
        chat({
          adapter,
          messages: [
            { role: 'user', content: 'Run both' },
            {
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call_approval',
                  type: 'function',
                  function: { name: 'approvedTool', arguments: '{}' },
                },
                {
                  id: 'call_client',
                  type: 'function',
                  function: { name: 'plainClient', arguments: '{}' },
                },
              ],
            },
          ],
          tools: [
            {
              ...serverTool('approvedTool', approvedExecute),
              needsApproval: true,
            },
            clientTool('plainClient'),
          ],
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          resume: [
            {
              interruptId: 'approval_call_approval',
              status: 'resolved',
              payload: true,
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(approvedExecute).not.toHaveBeenCalled()
      expect(calls).toHaveLength(0)
      expect(chunks).toEqual([
        expect.objectContaining({
          type: EventType.RUN_ERROR,
          metadata: expect.objectContaining({
            tanstack: expect.objectContaining({
              interruptErrors: expect.arrayContaining([
                expect.objectContaining({
                  interruptId: 'client_tool_call_client',
                  code: 'unknown-interrupt',
                }),
                expect.objectContaining({
                  scope: 'batch',
                  code: 'incomplete-batch',
                  interruptIds: [
                    'approval_call_approval',
                    'client_tool_call_client',
                  ],
                }),
              ]),
            }),
          }),
        }),
      ])
      expect(chunks[0]).not.toHaveProperty('tanstack:interruptErrors')
    })

    it('keeps mixed interrupt identities and order stable during ephemeral reconstruction', async () => {
      const approvedExecute = vi.fn().mockReturnValue({ approved: true })
      const tools = [
        clientTool('plainClient'),
        {
          ...serverTool('approvedTool', approvedExecute),
          needsApproval: true,
        },
      ]
      const history = [
        { role: 'user' as const, content: 'Run both' },
        {
          role: 'assistant' as const,
          content: '',
          toolCalls: [
            {
              id: 'call_client',
              type: 'function' as const,
              function: { name: 'plainClient', arguments: '{}' },
            },
            {
              id: 'call_approval',
              type: 'function' as const,
              function: { name: 'approvedTool', arguments: '{}' },
            },
          ],
        },
      ]
      const initialAdapter = createMockAdapter({
        iterations: [
          [
            ev.runStarted('interrupted-run'),
            ev.toolStart('call_client', 'plainClient', 0),
            ev.toolArgs('call_client', '{}'),
            ev.toolStart('call_approval', 'approvedTool', 1),
            ev.toolArgs('call_approval', '{}'),
            ev.runFinished('tool_calls', 'interrupted-run'),
          ],
        ],
      })

      const initialChunks = await collectChunks(
        chat({
          adapter: initialAdapter.adapter,
          messages: [{ role: 'user', content: 'Run both' }],
          tools,
          threadId: 'thread-1',
          runId: 'interrupted-run',
        }) as AsyncIterable<StreamChunk>,
      )
      const initialOutcome = expectSingleRunFinished(initialChunks).outcome
      expect(initialOutcome?.type).toBe('interrupt')
      if (initialOutcome?.type !== 'interrupt') {
        throw new Error('Expected an interrupt outcome')
      }
      const initialInterruptIds = initialOutcome.interrupts.map(
        (interrupt) => interrupt.id,
      )
      expect(initialInterruptIds).toEqual([
        'approval_call_approval',
        'client_tool_call_client',
      ])

      const continuationAdapter = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })
      const continuationChunks = await collectChunks(
        chat({
          adapter: continuationAdapter.adapter,
          messages: history,
          tools,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          resume: [
            {
              interruptId: 'approval_call_approval',
              status: 'resolved',
              payload: 'invalid-decision',
            },
            {
              interruptId: 'client_tool_call_client',
              status: 'resolved',
              payload: { result: 'done' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(approvedExecute).not.toHaveBeenCalled()
      expect(continuationAdapter.calls).toHaveLength(0)
      expect(continuationChunks).toEqual([
        expect.objectContaining({
          type: EventType.RUN_ERROR,
          metadata: expect.objectContaining({
            tanstack: expect.objectContaining({
              interruptErrors: expect.arrayContaining([
                expect.objectContaining({
                  scope: 'batch',
                  code: 'item-validation-failed',
                  interruptIds: initialInterruptIds,
                }),
              ]),
            }),
          }),
        }),
      ])
      expect(continuationChunks[0]).not.toHaveProperty(
        'tanstack:interruptErrors',
      )
    })

    it('resolves sequential client tools one call at a time', async () => {
      const history = [
        { role: 'user' as const, content: 'Run both' },
        {
          role: 'assistant' as const,
          content: '',
          toolCalls: [
            {
              id: 'call_a',
              type: 'function' as const,
              function: { name: 'firstClient', arguments: '{}' },
            },
            {
              id: 'call_b',
              type: 'function' as const,
              function: { name: 'secondClient', arguments: '{}' },
            },
          ],
        },
      ]
      const tools = [clientTool('firstClient'), clientTool('secondClient')]

      const firstAdapter = createMockAdapter({ iterations: [] })
      const firstChunks = await collectChunks(
        chat({
          adapter: firstAdapter.adapter,
          messages: history,
          tools,
          threadId: 'thread-1',
          runId: 'run-1',
          toolExecution: 'sequential',
        }) as AsyncIterable<StreamChunk>,
      )
      expect(firstAdapter.calls).toHaveLength(0)
      expect(expectSingleRunFinished(firstChunks)).toMatchObject({
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_call_a',
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'call_a',
            },
          ],
        },
      })

      const secondAdapter = createMockAdapter({ iterations: [] })
      const secondChunks = await collectChunks(
        chat({
          adapter: secondAdapter.adapter,
          messages: history,
          tools,
          threadId: 'thread-1',
          runId: 'run-2',
          parentRunId: 'run-1',
          toolExecution: 'sequential',
          resume: [
            {
              interruptId: 'client_tool_call_a',
              status: 'resolved',
              payload: { result: 'a' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      expect(
        secondChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(secondAdapter.calls).toHaveLength(0)
      expect(expectSingleRunFinished(secondChunks)).toMatchObject({
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_call_b',
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'call_b',
            },
          ],
        },
      })

      const thirdAdapter = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Done'), ev.runFinished('stop')],
        ],
      })
      const thirdChunks = await collectChunks(
        chat({
          adapter: thirdAdapter.adapter,
          messages: [
            ...history,
            {
              role: 'tool' as const,
              toolCallId: 'call_a',
              content: JSON.stringify({ result: 'a' }),
            },
          ],
          tools,
          threadId: 'thread-1',
          runId: 'run-3',
          parentRunId: 'run-2',
          toolExecution: 'sequential',
          resume: [
            {
              interruptId: 'client_tool_call_b',
              status: 'resolved',
              payload: { result: 'b' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      expect(
        thirdChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(thirdAdapter.calls).toHaveLength(1)
      expect(thirdAdapter.calls[0]!.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'tool',
            toolCallId: 'call_a',
            content: JSON.stringify({ result: 'a' }),
          }),
          expect.objectContaining({
            role: 'tool',
            toolCallId: 'call_b',
            content: JSON.stringify({ result: 'b' }),
          }),
        ]),
      )
      expect(expectSingleRunFinished(thirdChunks).outcome?.type).not.toBe(
        'interrupt',
      )
    })

    it('runs an earlier held server tool before a sequential client tool after an invalid approval', async () => {
      const ran: Array<string> = []
      const plain = serverTool('plain', () => {
        ran.push('plain')
        return 'ok'
      })
      const gated = {
        ...serverTool('gated', () => {
          ran.push('gated')
          return 'ok'
        }),
        needsApproval: true,
        inputSchema: {
          type: 'object',
          properties: { n: { type: 'number' } },
          required: ['n'],
        },
      }
      const tools = [plain, gated, clientTool('client')]
      const history = [
        { role: 'user' as const, content: 'Run all' },
        {
          role: 'assistant' as const,
          content: '',
          toolCalls: [
            {
              id: 'call_s',
              type: 'function' as const,
              function: { name: 'plain', arguments: '{}' },
            },
            {
              id: 'call_a',
              type: 'function' as const,
              function: { name: 'gated', arguments: '{}' },
            },
            {
              id: 'call_c',
              type: 'function' as const,
              function: { name: 'client', arguments: '{}' },
            },
          ],
        },
      ]

      const firstAdapter = createMockAdapter({ iterations: [] })
      const firstChunks = await collectChunks(
        chat({
          adapter: firstAdapter.adapter,
          messages: history,
          tools,
          threadId: 'thread-1',
          runId: 'run-1',
          toolExecution: 'sequential',
        }) as AsyncIterable<StreamChunk>,
      )
      expect(ran).toEqual(['plain'])
      expect(
        firstChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(
        firstChunks.some(
          (chunk) =>
            chunk.type === EventType.TOOL_CALL_RESULT &&
            chunk.toolCallId === 'call_s',
        ),
      ).toBe(true)
      expect(
        firstChunks.some(
          (chunk) =>
            chunk.type === EventType.TOOL_CALL_RESULT &&
            chunk.toolCallId === 'call_a',
        ),
      ).toBe(true)
      expect(expectSingleRunFinished(firstChunks)).toMatchObject({
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_call_c',
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'call_c',
            },
          ],
        },
      })

      const resultMessages = firstChunks.flatMap((chunk) =>
        chunk.type === EventType.TOOL_CALL_RESULT &&
        'content' in chunk &&
        typeof chunk.content === 'string'
          ? [
              {
                role: 'tool' as const,
                toolCallId: chunk.toolCallId,
                content: chunk.content,
              },
            ]
          : [],
      )
      const secondAdapter = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Done'), ev.runFinished('stop')],
        ],
      })
      const secondChunks = await collectChunks(
        chat({
          adapter: secondAdapter.adapter,
          messages: [...history, ...resultMessages],
          tools,
          threadId: 'thread-1',
          runId: 'run-2',
          parentRunId: 'run-1',
          toolExecution: 'sequential',
          resume: [
            {
              interruptId: 'client_tool_call_c',
              status: 'resolved',
              payload: { result: 'c' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      expect(
        secondChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(secondAdapter.calls).toHaveLength(1)
      expect(expectSingleRunFinished(secondChunks).outcome?.type).not.toBe(
        'interrupt',
      )
    })

    it('runs an earlier approved sequential tool before a later approval wait', async () => {
      const ran: Array<string> = []
      const gatedA = {
        ...serverTool('gatedA', () => {
          ran.push('gatedA')
          return 'a'
        }),
        needsApproval: true,
      }
      const gatedB = {
        ...serverTool('gatedB', () => {
          ran.push('gatedB')
          return 'b'
        }),
        needsApproval: true,
      }
      const tools = [gatedA, clientTool('client'), gatedB]
      const history = [
        { role: 'user' as const, content: 'Run all' },
        {
          role: 'assistant' as const,
          content: '',
          toolCalls: [
            {
              id: 'call_a',
              type: 'function' as const,
              function: { name: 'gatedA', arguments: '{}' },
            },
            {
              id: 'call_c',
              type: 'function' as const,
              function: { name: 'client', arguments: '{}' },
            },
            {
              id: 'call_b',
              type: 'function' as const,
              function: { name: 'gatedB', arguments: '{}' },
            },
          ],
        },
      ]

      const firstAdapter = createMockAdapter({ iterations: [] })
      const firstChunks = await collectChunks(
        chat({
          adapter: firstAdapter.adapter,
          messages: history,
          tools,
          threadId: 'thread-1',
          runId: 'run-1',
          toolExecution: 'sequential',
        }) as AsyncIterable<StreamChunk>,
      )
      expect(ran).toEqual([])
      expect(expectSingleRunFinished(firstChunks)).toMatchObject({
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'approval_call_a',
              reason: 'tool_call',
              toolCallId: 'call_a',
            },
            {
              id: 'client_tool_call_c',
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'call_c',
            },
          ],
        },
      })

      const secondAdapter = createMockAdapter({ iterations: [] })
      const secondChunks = await collectChunks(
        chat({
          adapter: secondAdapter.adapter,
          messages: history,
          tools,
          threadId: 'thread-1',
          runId: 'run-2',
          parentRunId: 'run-1',
          toolExecution: 'sequential',
          resume: [
            {
              interruptId: 'approval_call_a',
              status: 'resolved',
              payload: true,
            },
            {
              interruptId: 'client_tool_call_c',
              status: 'resolved',
              payload: { result: 'c' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      expect(
        secondChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(ran).toEqual(['gatedA'])
      expect(secondAdapter.calls).toHaveLength(0)
      expect(expectSingleRunFinished(secondChunks)).toMatchObject({
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'approval_call_b',
              reason: 'tool_call',
              toolCallId: 'call_b',
            },
          ],
        },
      })

      const resultMessages = secondChunks.flatMap((chunk) =>
        chunk.type === EventType.TOOL_CALL_RESULT &&
        'content' in chunk &&
        typeof chunk.content === 'string'
          ? [
              {
                role: 'tool' as const,
                toolCallId: chunk.toolCallId,
                content: chunk.content,
              },
            ]
          : [],
      )
      const thirdAdapter = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Done'), ev.runFinished('stop')],
        ],
      })
      const thirdChunks = await collectChunks(
        chat({
          adapter: thirdAdapter.adapter,
          messages: [...history, ...resultMessages],
          tools,
          threadId: 'thread-1',
          runId: 'run-3',
          parentRunId: 'run-2',
          toolExecution: 'sequential',
          resume: [
            {
              interruptId: 'approval_call_b',
              status: 'resolved',
              payload: true,
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      expect(
        thirdChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(ran).toEqual(['gatedA', 'gatedB'])
      expect(thirdAdapter.calls).toHaveLength(1)
      expect(expectSingleRunFinished(thirdChunks).outcome?.type).not.toBe(
        'interrupt',
      )
    })

    it('should end with an interrupt outcome for client tools with needsApproval', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'clientDanger'),
            ev.toolArgs('call_1', '{}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Do something' }],
        tools: [clientTool('clientDanger', { needsApproval: true })],
        middleware: [interruptSnapshotMiddleware()],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      const runFinished = expectSingleRunFinished(chunks)
      expect(runFinished).toMatchObject({
        type: 'RUN_FINISHED',
        metadata: { tanstack: { finishReason: 'tool_calls' } },
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'approval_call_1',
              reason: 'tool_call',
              toolCallId: 'call_1',
              metadata: {
                kind: 'approval',
                toolName: 'clientDanger',
                input: {},
              },
            },
          ],
        },
      })
    })

    it('should end with an interrupt outcome for client tool execution waits', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'clientSearch'),
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Search for test' }],
        tools: [clientTool('clientSearch')],
        middleware: [interruptSnapshotMiddleware()],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const runFinished = expectSingleRunFinished(chunks)

      expect(runFinished).toMatchObject({
        type: 'RUN_FINISHED',
        metadata: { tanstack: { finishReason: 'tool_calls' } },
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_call_1',
              reason: 'tanstack:client_tool_execution',
              message: 'Client tool clientSearch is ready to run',
              toolCallId: 'call_1',
              metadata: {
                kind: 'client_tool',
                toolName: 'clientSearch',
                input: { query: 'test' },
              },
            },
          ],
        },
      })
      expect(
        chunks.some(
          (c) =>
            c.type === 'CUSTOM' && (c as any).name === 'tool-input-available',
        ),
      ).toBe(false)
    })

    it('should not expose internal lazy-tool waits as interrupts', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'missingLazyTool'),
            ev.toolArgs('call_1', '{}'),
            ev.runFinished('tool_calls'),
          ],
          [ev.runStarted(), ev.textContent('done'), ev.runFinished('stop')],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Use the lazy tool' }],
        tools: [lazyServerTool('missingLazyTool', () => ({ ok: true }))],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const runFinished = chunks.findLast((c) => c.type === 'RUN_FINISHED')
      expect((runFinished as any)?.outcome?.type).not.toBe('interrupt')
    })
  })

  // ==========================================================================
  // A request that sends the thread the server stored
  // ==========================================================================
  describe('a request that sends the stored thread', () => {
    /**
     * Resume a run from the thread a server stored when the run asked about
     * these calls, with the client's answers in `resume` or in the stored
     * `rows`. Returns the stream and the tool rows the run stores
     * (onFinish's ctx.messages).
     */
    async function resumeStoredThread(options: {
      calls: Array<{ id: string; name: string }>
      tools: Array<Tool>
      resume?: Array<RunAgentResumeItem>
      rows?: Array<ModelMessage>
    }) {
      const stored: Array<ModelMessage> = []
      const { adapter } = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Done'), ev.runFinished('stop')],
        ],
      })
      const chunks = await collectChunks(
        chat({
          adapter,
          threadId: 'thread-1',
          runId: 'continuation-run',
          parentRunId: 'interrupted-run',
          messages: [
            { role: 'user', content: 'Go' },
            {
              role: 'assistant',
              content: '',
              toolCalls: options.calls.map(({ id, name }) => ({
                id,
                type: 'function' as const,
                function: { name, arguments: '{}' },
              })),
            },
            ...(options.rows ?? []),
          ],
          tools: options.tools,
          ...(options.resume && { resume: options.resume }),
          middleware: [
            {
              name: 'store-thread',
              onFinish: (ctx) => {
                stored.push(...ctx.messages)
              },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      return { chunks, toolRows: stored.filter((m) => m.role === 'tool') }
    }

    it('keeps the approval of a client tool that the client still has to run', async () => {
      const { chunks, toolRows } = await resumeStoredThread({
        calls: [{ id: 'call_ask', name: 'askUser' }],
        tools: [clientTool('askUser', { needsApproval: true })],
        resume: [
          {
            interruptId: 'approval_call_ask',
            status: 'resolved',
            payload: true,
          },
        ],
      })

      const finished = chunks.findLast((c) => c.type === EventType.RUN_FINISHED)
      expect(
        finished?.type === EventType.RUN_FINISHED &&
          finished.outcome?.type === 'interrupt'
          ? finished.outcome.interrupts.map((i) => i.id)
          : [],
      ).toEqual(['client_tool_call_ask'])
      // The client's chat holds this reply too: the thread keeps the user's
      // approval until the client's result takes its place.
      expect(toolRows).toEqual([
        expect.objectContaining({
          role: 'tool',
          toolCallId: 'call_ask',
          content:
            '{"approved":true,"pendingExecution":true,"message":"User approved this action"}',
          metadata: { tanstack: { toolResultKind: 'approval' } },
        }),
      ])
    })

    it('stores the answers the client sent before the results the run makes', async () => {
      const { chunks, toolRows } = await resumeStoredThread({
        calls: [
          { id: 'call_gate', name: 'guarded' },
          { id: 'call_ask', name: 'askUser' },
        ],
        tools: [
          { ...serverTool('guarded', () => 'ran'), needsApproval: true },
          clientTool('askUser'),
        ],
        resume: [
          {
            interruptId: 'approval_call_gate',
            status: 'resolved',
            payload: true,
          },
          {
            interruptId: 'client_tool_call_ask',
            status: 'resolved',
            payload: 'answer',
          },
        ],
      })

      // The client had its answer before the request, as its chat shows it.
      expect(toolRows.map((row) => row.toolCallId)).toEqual([
        'call_ask',
        'call_gate',
      ])
      expect(
        chunks.flatMap((c) =>
          c.type === EventType.TOOL_CALL_RESULT ? [c.toolCallId] : [],
        ),
      ).toEqual(['call_ask', 'call_gate'])
    })

    /** The denial reply row a store keeps from an older client's chat. */
    const deniedRow = (toolCallId: string): ModelMessage => ({
      role: 'tool',
      toolCallId,
      content: approvalReplyContent(false),
      metadata: { tanstack: { toolResultOutcome: 'denied' } },
    })

    it('reads a denial row that comes with no resume entry as the answer', async () => {
      const { chunks } = await resumeStoredThread({
        calls: [{ id: 'call_gate', name: 'guarded' }],
        tools: [{ ...serverTool('guarded', () => 'ran'), needsApproval: true }],
        rows: [deniedRow('call_gate')],
      })

      const result = chunks.find(
        (c) =>
          c.type === EventType.TOOL_CALL_RESULT && c.toolCallId === 'call_gate',
      )
      expect(tanstackMetadata(result)).toMatchObject({
        toolResultOutcome: 'denied',
      })
      expect(
        chunks.some(
          (c) =>
            c.type === EventType.RUN_FINISHED &&
            c.outcome?.type === 'interrupt',
        ),
      ).toBe(false)
    })

    it('does not take the denial row of a client gate as its result', async () => {
      const { chunks } = await resumeStoredThread({
        calls: [{ id: 'call_ask', name: 'askUser' }],
        tools: [clientTool('askUser', { needsApproval: true })],
        rows: [deniedRow('call_ask')],
      })

      const result = chunks.find(
        (c) =>
          c.type === EventType.TOOL_CALL_RESULT && c.toolCallId === 'call_ask',
      )
      expect(tanstackMetadata(result)).toMatchObject({
        toolResultOutcome: 'denied',
      })
    })

    it('sends RUN_STARTED before the results of the calls it answers', async () => {
      const { chunks } = await resumeStoredThread({
        calls: [{ id: 'call_ask', name: 'askUser' }],
        tools: [clientTool('askUser')],
        resume: [
          {
            interruptId: 'client_tool_call_ask',
            status: 'resolved',
            payload: 'answer',
          },
        ],
      })

      expect(chunks.map((c) => c.type).slice(0, 2)).toEqual([
        EventType.RUN_STARTED,
        EventType.TOOL_CALL_RESULT,
      ])
      expect(
        chunks.filter((c) => c.type === EventType.RUN_STARTED),
      ).toMatchObject([{ runId: 'continuation-run' }])
    })
  })

  // ==========================================================================
  // Pending tool calls from messages
  // ==========================================================================
  describe('pending tool calls from messages', () => {
    it('should detect and execute pending tool calls from initial messages', async () => {
      const executeSpy = vi.fn().mockReturnValue({ temp: 72 })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          // After pending tool is executed, the engine calls the adapter for the next response
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('72F in NYC'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Weather?' },
          {
            role: 'assistant',
            content: 'Let me check.',
            toolCalls: [
              {
                id: 'call_1',
                type: 'function' as const,
                function: { name: 'getWeather', arguments: '{"city":"NYC"}' },
              },
            ],
          },
          // No tool result message -> pending!
        ],
        tools: [serverTool('getWeather', executeSpy)],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Tool should have been executed as pending
      expect(executeSpy).toHaveBeenCalledTimes(1)

      // TOOL_CALL_RESULT with content should be in the stream
      // (TOOL_CALL_END's `result` is stripped by strip-to-spec middleware)
      const toolResultChunks = chunks.filter(
        (c) => c.type === 'TOOL_CALL_RESULT' && 'content' in c && c.content,
      )
      expect(toolResultChunks.length).toBeGreaterThanOrEqual(1)

      // Adapter should have been called with the tool result in messages
      expect(calls).toHaveLength(1)
      const adapterMessages = calls[0]!.messages as Array<{ role: string }>
      const toolMsg = adapterMessages.find((m) => m.role === 'tool')
      expect(toolMsg).toBeDefined()
    })

    it.each([
      { answer: false, modelCalls: 0 },
      { answer: undefined, modelCalls: 1 },
    ])(
      'asks onShouldContinue after resumed tools: $answer gives $modelCalls model calls',
      async ({ answer, modelCalls }) => {
        const executeSpy = vi.fn().mockReturnValue({ temp: 72 })
        const onShouldContinue = vi.fn(() => answer)
        const { adapter, calls } = createMockAdapter({
          iterations: [
            [
              ev.runStarted(),
              ev.textStart(),
              ev.textContent('72F in NYC'),
              ev.textEnd(),
              ev.runFinished('stop'),
            ],
          ],
        })

        const chunks = await collectChunks(
          chat({
            adapter,
            threadId: 'thread-1',
            messages: [
              { role: 'user', content: 'Weather?' },
              {
                role: 'assistant',
                content: 'Let me check.',
                toolCalls: [
                  {
                    id: 'call_1',
                    type: 'function' as const,
                    function: {
                      name: 'getWeather',
                      arguments: '{"city":"NYC"}',
                    },
                  },
                ],
              },
            ],
            tools: [serverTool('getWeather', executeSpy)],
            middleware: [defineChatMiddleware({ onShouldContinue })],
          }) as AsyncIterable<StreamChunk>,
        )

        expect(executeSpy).toHaveBeenCalledTimes(1)
        expect(onShouldContinue).toHaveBeenCalled()
        expect(calls).toHaveLength(modelCalls)
        // One terminal: the run ends cleanly, with or without the call.
        expectSingleRunFinished(chunks)
      },
    )

    it('should skip pending tool calls that already have results', async () => {
      const executeSpy = vi.fn().mockReturnValue({ temp: 72 })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Already answered.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Weather?' },
          {
            role: 'assistant',
            content: 'Let me check.',
            toolCalls: [
              {
                id: 'call_1',
                type: 'function' as const,
                function: { name: 'getWeather', arguments: '{"city":"NYC"}' },
              },
            ],
          },
          // Tool result IS present -> not pending
          { role: 'tool', content: '{"temp":72}', toolCallId: 'call_1' },
        ],
        tools: [serverTool('getWeather', executeSpy)],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Tool should NOT have been executed again
      expect(executeSpy).not.toHaveBeenCalled()
      expect(calls).toHaveLength(1)
    })

    it.each([
      {
        name: 'a marked JSON-text string',
        content: '{"pendingExecution":true}',
        metadata: { tanstack: { toolResultKind: 'text' as const } },
      },
      {
        name: 'an unmarked tool value with pendingExecution',
        content: '{"pendingExecution":true,"approved":true}',
        metadata: undefined,
      },
    ])(
      'does not treat $name as an approval reply',
      async ({ content, metadata }) => {
        const executeSpy = vi.fn().mockReturnValue({ ok: true })

        const { adapter, calls } = createMockAdapter({
          iterations: [
            [
              ev.runStarted(),
              ev.textStart(),
              ev.textContent('Already answered.'),
              ev.textEnd(),
              ev.runFinished('stop'),
            ],
          ],
        })

        await collectChunks(
          chat({
            threadId: 'thread-1',
            adapter,
            messages: [
              { role: 'user', content: 'Look it up' },
              {
                role: 'assistant',
                content: 'Let me check.',
                toolCalls: [
                  {
                    id: 'call_1',
                    type: 'function' as const,
                    function: { name: 'lookup', arguments: '{}' },
                  },
                ],
              },
              { role: 'tool', content, toolCallId: 'call_1', metadata },
            ],
            tools: [serverTool('lookup', executeSpy)],
          }) as AsyncIterable<StreamChunk>,
        )

        expect(executeSpy).not.toHaveBeenCalled()
        expect(calls).toHaveLength(1)
      },
    )

    it('should emit only TOOL_CALL_RESULT for pending tool calls', async () => {
      const executeSpy = vi.fn().mockReturnValue({ temp: 72 })

      const { adapter } = createMockAdapter({
        iterations: [
          // After pending tool is executed, the engine calls the adapter for the next response
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('72F in NYC'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Weather?' },
          {
            role: 'assistant',
            content: 'Let me check.',
            toolCalls: [
              {
                id: 'call_1',
                type: 'function' as const,
                function: { name: 'getWeather', arguments: '{"city":"NYC"}' },
              },
            ],
          },
          // No tool result message -> pending!
        ],
        tools: [serverTool('getWeather', executeSpy)],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Tool should have been executed
      expect(executeSpy).toHaveBeenCalledTimes(1)

      expect(
        chunks
          .filter((c) => 'toolCallId' in c && c.toolCallId === 'call_1')
          .map((c) => c.type),
      ).toEqual([EventType.TOOL_CALL_RESULT])
    })

    it('should emit only TOOL_CALL_RESULT for each pending tool call in a batch', async () => {
      const weatherSpy = vi.fn().mockReturnValue({ temp: 72 })
      const timeSpy = vi.fn().mockReturnValue({ time: '3pm' })

      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Done.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Weather and time?' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call_weather',
                type: 'function' as const,
                function: { name: 'getWeather', arguments: '{"city":"NYC"}' },
              },
              {
                id: 'call_time',
                type: 'function' as const,
                function: { name: 'getTime', arguments: '{"tz":"EST"}' },
              },
            ],
          },
          // No tool results -> both pending
        ],
        tools: [
          serverTool('getWeather', weatherSpy),
          serverTool('getTime', timeSpy),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Both tools should have been executed
      expect(weatherSpy).toHaveBeenCalledTimes(1)
      expect(timeSpy).toHaveBeenCalledTimes(1)

      for (const id of ['call_weather', 'call_time']) {
        expect(
          chunks
            .filter((c) => 'toolCallId' in c && c.toolCallId === id)
            .map((c) => c.type),
        ).toEqual([EventType.TOOL_CALL_RESULT])
      }
    })

    it('should emit only TOOL_CALL_RESULT for the server tool in a mixed pending batch', async () => {
      const weatherSpy = vi.fn().mockReturnValue({ temp: 72 })

      const { adapter } = createMockAdapter({ iterations: [] })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Weather and notify?' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call_server',
                type: 'function' as const,
                function: { name: 'getWeather', arguments: '{"city":"NYC"}' },
              },
              {
                id: 'call_client',
                type: 'function' as const,
                function: {
                  name: 'showNotification',
                  arguments: '{"message":"done"}',
                },
              },
            ],
          },
          // No tool results -> both pending
        ],
        tools: [
          serverTool('getWeather', weatherSpy),
          clientTool('showNotification'),
        ],
        middleware: [interruptSnapshotMiddleware()],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Server tool should have executed
      expect(weatherSpy).toHaveBeenCalledTimes(1)

      expect(
        chunks
          .filter((c) => 'toolCallId' in c && c.toolCallId === 'call_server')
          .map((c) => c.type),
      ).toEqual([EventType.TOOL_CALL_RESULT])
    })

    it('should replace pendingExecution placeholder with the real tool result (issue #532)', async () => {
      const executeSpy = vi.fn().mockReturnValue({ status: 'ok' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Done.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      // Simulate the UIMessages a client sends back after approving a tool.
      // The chat activity extracts the approval decision from the
      // `approval-responded` part and converts the rest into ModelMessages,
      // which includes a placeholder `tool` message marked pendingExecution.
      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          {
            id: 'm-user',
            role: 'user',
            parts: [{ type: 'text', content: 'Run it' }],
          },
          {
            id: 'm-assistant',
            role: 'assistant',
            parts: [
              {
                type: 'tool-call',
                id: 'call_approval',
                name: 'approvedTool',
                arguments: '{"x":1}',
                state: 'approval-responded',
                approval: {
                  id: 'approval_call_approval',
                  needsApproval: true,
                  approved: true,
                },
              },
            ],
          },
        ] as any,
        tools: [
          { ...serverTool('approvedTool', executeSpy), needsApproval: true },
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // The tool must have actually executed because the placeholder marks
      // it as pendingExecution.
      expect(executeSpy).toHaveBeenCalledTimes(1)

      expect(
        chunks
          .filter((c) => 'toolCallId' in c && c.toolCallId === 'call_approval')
          .map((c) => c.type),
      ).toEqual([EventType.TOOL_CALL_RESULT])

      // The follow-up adapter call (after the tool ran) must see the real
      // tool result, not the placeholder. With the placeholder still in the
      // messages array, the Anthropic adapter's tool_result de-dup would
      // keep the placeholder and drop the real result.
      expect(calls).toHaveLength(1)
      const adapterMessages = calls[0]!.messages as Array<{
        role: string
        content: unknown
        toolCallId?: string
      }>
      const toolMessages = adapterMessages.filter(
        (m) => m.role === 'tool' && m.toolCallId === 'call_approval',
      )
      expect(toolMessages).toHaveLength(1)
      expect(toolMessages[0]!.content).toBe(JSON.stringify({ status: 'ok' }))
    })
  })

  // ==========================================================================
  // Answers cut at the output limit
  // ==========================================================================
  describe('answers cut at the output limit', () => {
    const DEFAULT_TEXT =
      'The answer stopped at the output limit, so no tool call in it ran. Send the tool calls again. Do not repeat text you already wrote. If one call has a large input, split the work into smaller calls.'
    // A strategy with no `length` stop: the model sends the cut calls again.
    const retry = maxIterations(5)
    const done = [
      ev.runStarted(),
      ev.textStart('msg-2'),
      ev.textContent('Done.', 'msg-2'),
      ev.textEnd('msg-2'),
      ev.runFinished('stop'),
    ]

    it('with a strategy that goes on, gives a cut call the text, does not run it, and calls the model again', async () => {
      const lookup = vi.fn(() => ({ found: true }))
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'lookup'),
            ev.toolArgs('call_1', '{"q":'),
            ev.runFinished('length'),
          ],
          done,
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Look it up' }],
          tools: [serverTool('lookup', lookup)],
          agentLoopStrategy: retry,
        }) as AsyncIterable<StreamChunk>,
      )

      expect(lookup).not.toHaveBeenCalled()
      expect(calls).toHaveLength(2)
      expect((calls[1]!.messages as Array<ModelMessage>).slice(1)).toEqual([
        expect.objectContaining({
          role: 'assistant',
          toolCalls: [expect.objectContaining({ id: 'call_1' })],
          metadata: {
            tanstack: expect.objectContaining({ finishReason: 'length' }),
          },
        }),
        {
          role: 'tool',
          toolCallId: 'call_1',
          content: DEFAULT_TEXT,
          error: DEFAULT_TEXT,
          metadata: { tanstack: { toolResultKind: 'text' } },
        },
      ])
      expect(chunks).toContainEqual(
        expect.objectContaining({
          type: EventType.TOOL_CALL_RESULT,
          toolCallId: 'call_1',
          content: DEFAULT_TEXT,
        }),
      )
      // The client reads the cut answer as a tool turn.
      expect(
        chunks
          .filter((item) => item.type === EventType.RUN_FINISHED)
          .map((item) => tanstackMetadata(item)?.finishReason),
      ).toEqual(['tool_calls', 'stop'])
    })

    it('lets onAfterToolCall replace the text of a cut call', async () => {
      const seen: Array<unknown> = []
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'lookup'),
            ev.toolArgs('call_1', '{"q":'),
            ev.runFinished('length'),
          ],
          done,
        ],
      })
      const rewrite = defineChatMiddleware({
        onAfterToolCall(_ctx, info) {
          seen.push(info.error)
          const cut =
            !info.ok &&
            info.error instanceof Error &&
            'code' in info.error &&
            info.error.code === 'max_tokens'
          if (!cut) return
          return {
            type: 'replaceResult',
            result: `The ${info.toolName} call was cut off. Send it again.`,
          }
        },
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Look it up' }],
          tools: [serverTool('lookup', () => ({ found: true }))],
          agentLoopStrategy: retry,
          middleware: [rewrite],
        }) as AsyncIterable<StreamChunk>,
      )

      const text = 'The lookup call was cut off. Send it again.'
      expect(seen).toEqual([
        expect.objectContaining({ message: DEFAULT_TEXT, code: 'max_tokens' }),
      ])
      expect(
        (calls[1]!.messages as Array<ModelMessage>).find(
          (message) => message.role === 'tool',
        ),
      ).toEqual({
        role: 'tool',
        toolCallId: 'call_1',
        content: text,
        error: text,
        metadata: { tanstack: { toolResultKind: 'text' } },
      })
      expect(chunks).toContainEqual(
        expect.objectContaining({
          type: EventType.TOOL_CALL_RESULT,
          toolCallId: 'call_1',
          content: text,
        }),
      )
    })

    it('gives each call of a cut answer the text, and asks nothing', async () => {
      const remove = vi.fn(() => ({ ok: true }))
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'remove'),
            ev.toolArgs('call_1', '{"path":"a.txt"}'),
            ev.toolEnd('call_1'),
            ev.toolStart('call_2', 'ask'),
            ev.toolArgs('call_2', '{"q":'),
            ev.runFinished('length'),
          ],
          done,
        ],
      })
      const onToolCall = vi.fn()
      const onStreamEnd = vi.fn()
      const processor = new StreamProcessor({
        events: { onToolCall, onStreamEnd },
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Remove and ask' }],
          tools: [
            { ...serverTool('remove', remove), needsApproval: true },
            clientTool('ask'),
          ],
          agentLoopStrategy: retry,
        }) as AsyncIterable<StreamChunk>,
      )
      for (const item of chunks) processor.processChunk(item)

      expect(remove).not.toHaveBeenCalled()
      expect(calls).toHaveLength(2)
      expect(
        (calls[1]!.messages as Array<ModelMessage>).filter(
          (message) => message.role === 'tool',
        ),
      ).toEqual(
        ['call_1', 'call_2'].map((toolCallId) => ({
          role: 'tool',
          toolCallId,
          content: DEFAULT_TEXT,
          error: DEFAULT_TEXT,
          metadata: { tanstack: { toolResultKind: 'text' } },
        })),
      )
      expect(
        chunks.some(
          (item) =>
            item.type === EventType.RUN_FINISHED &&
            item.outcome?.type === 'interrupt',
        ),
      ).toBe(false)
      // The client waits through the cut call, and runs no tool.
      expect(onToolCall).not.toHaveBeenCalled()
      expect(onStreamEnd).toHaveBeenCalledTimes(1)
    })

    it('counts each cut answer as an iteration of the loop strategy', async () => {
      const cut = (id: string) => [
        ev.runStarted(),
        ev.toolStart(id, 'lookup'),
        ev.toolArgs(id, '{"q":'),
        ev.runFinished('length'),
      ]
      const { adapter, calls } = createMockAdapter({
        iterations: [cut('call_1'), cut('call_2'), cut('call_3')],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Look it up' }],
          tools: [serverTool('lookup', () => ({ found: true }))],
          agentLoopStrategy: (state) => state.iterationCount < 2,
        }) as AsyncIterable<StreamChunk>,
      )

      expect(calls).toHaveLength(2)
      // The second cut answer stops the loop, so it keeps `length`.
      expect(
        chunks
          .filter((item) => item.type === EventType.RUN_FINISHED)
          .map((item) => tanstackMetadata(item)?.finishReason),
      ).toEqual(['tool_calls', 'length'])
    })

    it('by default, gives the cut call its result and ends the run with length', async () => {
      const lookup = vi.fn(() => ({ found: true }))
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Let me look.'),
            ev.textEnd(),
            ev.toolStart('call_1', 'lookup'),
            ev.toolArgs('call_1', '{"q":'),
            ev.runFinished('length'),
          ],
          done,
        ],
      })
      let transcript: Array<ModelMessage> = []
      const afterToolCall = vi.fn()
      const keep = defineChatMiddleware({
        onFinish(ctx) {
          transcript = [...ctx.messages]
        },
        onAfterToolCall: afterToolCall,
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Look it up' }],
          tools: [serverTool('lookup', lookup)],
          middleware: [keep],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(lookup).not.toHaveBeenCalled()
      expect(afterToolCall).toHaveBeenCalledTimes(1)
      expect(calls).toHaveLength(1)
      expect(tanstackMetadata(expectSingleRunFinished(chunks))).toMatchObject({
        finishReason: 'length',
        // The default strategy stops on `length`.
        loopStopped: true,
      })
      // The result comes before the RUN_FINISHED that ends the run.
      expect(
        chunks
          .filter(
            (item) =>
              item.type === EventType.TOOL_CALL_RESULT ||
              item.type === EventType.RUN_FINISHED,
          )
          .map((item) => item.type),
      ).toEqual([EventType.TOOL_CALL_RESULT, EventType.RUN_FINISHED])
      expect(transcript.slice(1)).toEqual([
        expect.objectContaining({
          role: 'assistant',
          content: 'Let me look.',
          toolCalls: [expect.objectContaining({ id: 'call_1' })],
          metadata: {
            tanstack: expect.objectContaining({
              finishReason: 'length',
              loopStopped: true,
            }),
          },
        }),
        {
          role: 'tool',
          toolCallId: 'call_1',
          content: DEFAULT_TEXT,
          error: DEFAULT_TEXT,
          metadata: { tanstack: { toolResultKind: 'text' } },
        },
      ])
    })

    it('ends the run with length when onShouldContinue stops after a cut answer', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'lookup'),
            ev.toolArgs('call_1', '{"q":'),
            ev.runFinished('length'),
          ],
          done,
        ],
      })
      const onShouldContinue = vi.fn(() => false)

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Look it up' }],
          tools: [serverTool('lookup', () => ({ found: true }))],
          agentLoopStrategy: retry,
          middleware: [defineChatMiddleware({ onShouldContinue })],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(calls).toHaveLength(1)
      // One loop decision for the cut answer.
      expect(onShouldContinue).toHaveBeenCalledTimes(1)
      expect(
        tanstackMetadata(expectSingleRunFinished(chunks))?.finishReason,
      ).toBe('length')
    })

    it('sends the input of a cut call that is not JSON as an empty object', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'lookup'),
            ev.toolArgs('call_1', '{"q":'),
            ev.runFinished('length'),
          ],
          done,
        ],
      })

      await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Look it up' }],
          tools: [serverTool('lookup', () => ({ found: true }))],
          agentLoopStrategy: retry,
        }) as AsyncIterable<StreamChunk>,
      )

      const assistant = (calls[1]!.messages as Array<ModelMessage>).find(
        (message) => message.role === 'assistant',
      )
      expect(assistant?.toolCalls?.[0]?.function.arguments).toBe('{}')
    })

    it('by default, the client runs no client tool of a cut answer', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'ask'),
            ev.toolArgs('call_1', '{}'),
            ev.toolEnd('call_1'),
            ev.toolStart('call_2', 'ask'),
            ev.toolArgs('call_2', '{"q":'),
            ev.runFinished('length'),
          ],
        ],
      })
      const onToolCall = vi.fn()
      const processor = new StreamProcessor({ events: { onToolCall } })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Ask' }],
          tools: [clientTool('ask')],
        }) as AsyncIterable<StreamChunk>,
      )
      for (const item of chunks) processor.processChunk(item)

      expect(onToolCall).not.toHaveBeenCalled()
    })

    it('does not run or ask for the calls of a cut answer in the history', async () => {
      const executeSpy = vi.fn().mockReturnValue({ ok: true })
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Going on.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })
      const call = (id: string, name: string) => ({
        id,
        type: 'function' as const,
        function: { name, arguments: '{}' },
      })

      // A client history that still has the cut calls without results.
      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [
            { role: 'user', content: 'Look up, remove, and ask' },
            {
              role: 'assistant',
              content: null,
              metadata: { tanstack: { finishReason: 'length' } },
              toolCalls: [
                call('call_1', 'lookup'),
                call('call_2', 'remove'),
                call('call_3', 'ask'),
              ],
            },
          ],
          tools: [
            serverTool('lookup', executeSpy),
            { ...serverTool('remove', executeSpy), needsApproval: true },
            clientTool('ask'),
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(executeSpy).not.toHaveBeenCalled()
      expect(expectSingleRunFinished(chunks).outcome?.type).not.toBe(
        'interrupt',
      )
      expect(calls).toHaveLength(1)
    })

    it('gives the calls of a cut answer a result at an afterModel interrupt', async () => {
      const review = defineInterrupt({
        id: 'after-model-cut',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call-draft', 'saveDraft'),
            ev.toolArgs('call-draft', '{}'),
            ev.toolEnd('call-draft'),
            ev.toolStart('call-remove', 'remove'),
            ev.toolArgs('call-remove', '{"path":'),
            ev.runFinished('length'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          interrupts: [review],
          middleware: [
            defineChatMiddleware({
              onInterruptBoundary(ctx) {
                if (ctx.phase !== 'afterModel') return
                return {
                  interrupts: [
                    review.interrupt({
                      key: 'after-model',
                      reason: 'review',
                      message: 'Review the answer',
                    }),
                  ],
                }
              },
            }),
          ],
          messages: [{ role: 'user', content: 'Save and remove' }],
          tools: [
            clientTool('saveDraft'),
            {
              ...serverTool('remove', () => ({ ok: true })),
              needsApproval: true,
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      const terminal = expectSingleRunFinished(chunks)
      if (terminal.outcome?.type !== 'interrupt') {
        throw new Error('Expected afterModel interrupt')
      }
      expect(terminal.outcome.interrupts).toEqual([
        expect.objectContaining({ reason: 'review' }),
      ])
      const snapshot = chunks.find(
        (item) => item.type === EventType.MESSAGES_SNAPSHOT,
      )
      if (!snapshot || snapshot.type !== EventType.MESSAGES_SNAPSHOT) {
        throw new Error('Expected messages snapshot')
      }
      expect(
        snapshot.messages
          .filter((message) => message.role === 'tool')
          .map((message) => [message.toolCallId, message.content]),
      ).toEqual([
        ['call-draft', DEFAULT_TEXT],
        ['call-remove', DEFAULT_TEXT],
      ])
    })
  })

  // ==========================================================================
  // Agent loop strategy
  // ==========================================================================
  describe('agent loop strategy', () => {
    it('should stop after custom strategy says stop', async () => {
      const executeSpy = vi.fn().mockReturnValue({ temp: 72 })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'getWeather'),
            ev.toolArgs('call_1', '{"city":"NYC"}'),
            ev.runFinished('tool_calls'),
          ],
          // This second iteration should NOT be reached
          [
            ev.runStarted(),
            ev.textContent('Should not see this'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather?' }],
        tools: [serverTool('getWeather', executeSpy)],
        // Strategy that stops immediately (no iterations)
        agentLoopStrategy: () => false,
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Only first adapter call (tool call) should happen
      // The tool is executed but the loop doesn't continue to a second model call
      expect(calls).toHaveLength(1)
    })

    it('should respect maxIterations strategy', async () => {
      const executeSpy = vi.fn().mockReturnValue({ data: 'result' })

      let callCount = 0
      const { adapter, calls } = createMockAdapter({
        chatStreamFn: () => {
          callCount++
          // Always return tool calls to test max iteration limit
          return (async function* () {
            yield ev.runStarted()
            yield ev.toolStart(`call_${callCount}`, 'repeater')
            yield ev.toolArgs(`call_${callCount}`, '{}')
            yield ev.runFinished('tool_calls')
          })()
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Repeat' }],
        tools: [serverTool('repeater', executeSpy)],
        // maxIterations(2): allows iteration 0 and 1
        agentLoopStrategy: (state) => state.iterationCount < 2,
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Should have called the adapter 2 times (iterations 0 and 1)
      // Each iteration has processText + executeToolCalls phases
      expect(calls.length).toBe(2)
    })

    describe('loopStopped', () => {
      const toolTurn = (id: string) => [
        ev.runStarted(),
        ev.toolStart(id, 'repeater'),
        ev.toolArgs(id, '{}'),
        ev.runFinished('tool_calls'),
      ]
      const textTurn = [
        ev.runStarted(),
        ev.textStart('msg-2'),
        ev.textContent('Done.', 'msg-2'),
        ev.textEnd('msg-2'),
        ev.runFinished('stop'),
      ]
      const runFinished = (chunks: Array<StreamChunk>) =>
        chunks.filter((item) => item.type === EventType.RUN_FINISHED)

      async function run(iterations: Array<Array<StreamChunk>>) {
        const { adapter, calls } = createMockAdapter({ iterations })
        let transcript: Array<ModelMessage> = []
        const chunks = await collectChunks(
          chat({
            threadId: 'thread-1',
            adapter,
            messages: [{ role: 'user', content: 'Repeat' }],
            tools: [serverTool('repeater', () => ({ ok: true }))],
            agentLoopStrategy: maxIterations(2),
            middleware: [
              defineChatMiddleware({
                onFinish(ctx) {
                  transcript = [...ctx.messages]
                },
              }),
            ],
          }) as AsyncIterable<StreamChunk>,
        )
        const assistants = transcript.filter((m) => m.role === 'assistant')
        return { calls, chunks, assistants }
      }

      it('ends a run that maxIterations stops with a loopStopped RUN_FINISHED', async () => {
        const { calls, chunks, assistants } = await run([
          toolTurn('call_1'),
          toolTurn('call_2'),
          textTurn,
        ])

        expect(calls).toHaveLength(2)
        const finished = runFinished(chunks)
        expect(
          finished.map((item) => tanstackMetadata(item)?.loopStopped),
        ).toEqual([undefined, undefined, true])
        // It comes last, after the tool results, and keeps the finish reason
        // of the last model call.
        expect(chunks.at(-1)).toBe(finished.at(-1))
        expect(tanstackMetadata(finished.at(-1))?.finishReason).toBe(
          'tool_calls',
        )
        expect(assistants.map((m) => tanstackMetadata(m)?.loopStopped)).toEqual(
          [undefined, true],
        )
      })

      it('does not mark a run that the model ends, also at the iteration limit', async () => {
        const { calls, chunks, assistants } = await run([
          toolTurn('call_1'),
          textTurn,
        ])

        expect(calls).toHaveLength(2)
        const finished = runFinished(chunks)
        expect(tanstackMetadata(finished.at(-1))?.finishReason).toBe('stop')
        expect(
          finished.some((item) => tanstackMetadata(item)?.loopStopped),
        ).toBe(false)
        expect(assistants.some((m) => tanstackMetadata(m)?.loopStopped)).toBe(
          false,
        )
      })

      it('puts loopStopped on the RUN_FINISHED of a streamed structured-output finalization', async () => {
        const { adapter } = createMockAdapter({
          iterations: [toolTurn('call_1'), toolTurn('call_2')],
          structuredOutput: async () => ({
            data: { status: 'ok' },
            rawText: '{"status":"ok"}',
          }),
        })
        let transcript: Array<ModelMessage> = []
        const chunks = await collectChunks(
          chat({
            threadId: 'thread-1',
            adapter,
            messages: [{ role: 'user', content: 'Repeat' }],
            tools: [serverTool('repeater', () => ({ ok: true }))],
            agentLoopStrategy: maxIterations(2),
            outputSchema: {
              type: 'object',
              properties: { status: { type: 'string' } },
              required: ['status'],
            },
            stream: true,
            middleware: [
              defineChatMiddleware({
                onFinish(ctx) {
                  transcript = [...ctx.messages]
                },
              }),
            ],
          }) as AsyncIterable<StreamChunk>,
        )

        // Each tool turn sends its RUN_FINISHED, as a run without a schema
        // does. The finalization sends the one that ends the run.
        const finishes = chunks.filter((c) => c.type === EventType.RUN_FINISHED)
        expect(
          finishes.map((c) => [
            tanstackMetadata(c)?.finishReason,
            tanstackMetadata(c)?.loopStopped,
          ]),
        ).toEqual([
          ['tool_calls', undefined],
          ['tool_calls', undefined],
          ['stop', true],
        ])
        expect(chunks.at(-1)).toBe(finishes.at(-1))
        // Only the row of the RUN_FINISHED that carries the stop: the last.
        const stopped = transcript.map(
          (m) => m.role === 'assistant' && tanstackMetadata(m)?.loopStopped,
        )
        expect(stopped.lastIndexOf(true)).toBe(transcript.length - 1)
        expect(stopped.filter((mark) => mark === true)).toHaveLength(1)
      })
    })

    it('should respect toolCallCount on strategy state (counts tools, not turns)', async () => {
      const executeSpy = vi.fn().mockReturnValue({ data: 'result' })

      let callCount = 0
      const { adapter, calls } = createMockAdapter({
        chatStreamFn: () => {
          callCount++
          // Each turn emits 2 parallel tool calls → 3 turns would be 6 tools
          return (async function* () {
            yield ev.runStarted()
            yield ev.toolStart(`call_${callCount}_a`, 'repeater', 0)
            yield ev.toolArgs(`call_${callCount}_a`, '{}')
            yield ev.toolStart(`call_${callCount}_b`, 'repeater', 1)
            yield ev.toolArgs(`call_${callCount}_b`, '{}')
            yield ev.runFinished('tool_calls')
          })()
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Repeat' }],
        tools: [serverTool('repeater', executeSpy)],
        // Allow only 3 cumulative tool calls — stops after turn 2 (4 tools emitted)
        agentLoopStrategy: (state) => state.toolCallCount < 3,
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Turn 0: 2 tools (count=2 < 3) → continue
      // Turn 1: 2 tools (count=4 >= 3) → stop further turns
      expect(calls.length).toBe(2)
      expect(executeSpy).toHaveBeenCalledTimes(4)
    })

    it('should expose lastTurnToolCallCount on strategy state', async () => {
      const executeSpy = vi.fn().mockReturnValue({ data: 'result' })
      const seenLastTurn: Array<number> = []

      let callCount = 0
      const { adapter } = createMockAdapter({
        chatStreamFn: () => {
          callCount++
          if (callCount === 1) {
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('call_a', 'repeater', 0)
              yield ev.toolArgs('call_a', '{}')
              yield ev.toolStart('call_b', 'repeater', 1)
              yield ev.toolArgs('call_b', '{}')
              yield ev.toolStart('call_c', 'repeater', 2)
              yield ev.toolArgs('call_c', '{}')
              yield ev.runFinished('tool_calls')
            })()
          }
          return (async function* () {
            yield ev.runStarted()
            yield ev.textContent('done')
            yield ev.runFinished('stop')
          })()
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Go' }],
        tools: [serverTool('repeater', executeSpy)],
        agentLoopStrategy: (state) => {
          seenLastTurn.push(state.lastTurnToolCallCount)
          return state.iterationCount < 2
        },
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      // After tool turn: lastTurnToolCallCount = 3; after text turn: 0
      expect(seenLastTurn).toContain(3)
      expect(seenLastTurn[seenLastTurn.length - 1]).toBe(0)
    })

    it('should cap parallel fan-out with onBeforeToolCall budget middleware', async () => {
      const executeSpy = vi.fn().mockReturnValue({ data: 'result' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_0', 'repeater', 0),
            ev.toolArgs('call_0', '{}'),
            ev.toolStart('call_1', 'repeater', 1),
            ev.toolArgs('call_1', '{}'),
            ev.toolStart('call_2', 'repeater', 2),
            ev.toolArgs('call_2', '{}'),
            ev.toolStart('call_3', 'repeater', 3),
            ev.toolArgs('call_3', '{}'),
            ev.toolStart('call_4', 'repeater', 4),
            ev.toolArgs('call_4', '{}'),
            ev.runFinished('tool_calls'),
          ],
          [ev.runStarted(), ev.textContent('done'), ev.runFinished('stop')],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Fan out' }],
        tools: [serverTool('repeater', executeSpy)],
        middleware: [toolCallBudget({ maxPerTurn: 2 })],
        // Allow a follow-up turn so we can inspect tool results on the adapter
        agentLoopStrategy: (state) => state.iterationCount < 2,
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Only first 2 of 5 tool calls execute
      expect(executeSpy).toHaveBeenCalledTimes(2)

      // Skipped calls still get error tool results in the stream
      // (TOOL_CALL_RESULT.content is the wire form; END.result is stripped by middleware)
      const toolResults = chunks.filter((c) => c.type === 'TOOL_CALL_RESULT')
      const skipped = toolResults.filter((c) => {
        const content = (c as { content?: unknown }).content
        return (
          typeof content === 'string' &&
          content.includes('exceeded maxToolCallsPerTurn')
        )
      })
      expect(skipped.length).toBe(3)

      // Follow-up model call sees all 5 tool results (2 real + 3 skipped)
      expect(calls.length).toBe(2)
      const followUpMessages = calls[1]!.messages as Array<{
        role: string
        toolCallId?: string
      }>
      const toolMessages = followUpMessages.filter((m) => m.role === 'tool')
      expect(toolMessages).toHaveLength(5)
    })

    it('counts skipped emissions toward max and stops further turns via onShouldContinue', async () => {
      const executeSpy = vi.fn().mockReturnValue({ data: 'result' })
      const seenCounts: Array<number> = []

      const { adapter, calls } = createMockAdapter({
        chatStreamFn: () => {
          // Fat turn: 8 parallel tools. If we only counted executed (3),
          // max: 5 would allow another model turn.
          return (async function* () {
            yield ev.runStarted()
            for (let i = 0; i < 8; i++) {
              yield ev.toolStart(`call_${i}`, 'repeater', i)
              yield ev.toolArgs(`call_${i}`, '{}')
            }
            yield ev.runFinished('tool_calls')
          })()
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Fan out' }],
        tools: [serverTool('repeater', executeSpy)],
        middleware: [toolCallBudget({ maxPerTurn: 3, max: 5 })],
        agentLoopStrategy: (state) => {
          seenCounts.push(state.toolCallCount)
          // Strategy alone would continue (high iteration budget); middleware stops
          return state.iterationCount < 10
        },
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(executeSpy).toHaveBeenCalledTimes(3)
      // All 8 emissions counted (not just 3 executed)
      expect(seenCounts).toContain(8)
      // Middleware onShouldContinue stops further model turns once count >= 5
      expect(calls.length).toBe(1)
    })

    it('maxPerTurn: 0 skips all tool execution', async () => {
      const executeSpy = vi.fn().mockReturnValue({ data: 'result' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('call_0', 'repeater', 0),
            ev.toolArgs('call_0', '{}'),
            ev.toolStart('call_1', 'repeater', 1),
            ev.toolArgs('call_1', '{}'),
            ev.runFinished('tool_calls'),
          ],
          [ev.runStarted(), ev.textContent('done'), ev.runFinished('stop')],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'None' }],
        tools: [serverTool('repeater', executeSpy)],
        middleware: [toolCallBudget({ maxPerTurn: 0 })],
        agentLoopStrategy: (state) => state.iterationCount < 2,
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(executeSpy).toHaveBeenCalledTimes(0)
      const skipped = chunks.filter((c) => {
        if (c.type !== 'TOOL_CALL_RESULT') return false
        const content = (c as { content?: unknown }).content
        return (
          typeof content === 'string' &&
          content.includes('exceeded maxToolCallsPerTurn')
        )
      })
      expect(skipped.length).toBe(2)
      // Follow-up still sees tool results for both calls
      expect(calls.length).toBe(2)
    })

    it('applies maxPerTurn to pending tool calls on resume', async () => {
      const executeSpy = vi.fn().mockReturnValue({ ok: true })
      let strategyToolCount = 0

      const { adapter, calls } = createMockAdapter({
        iterations: [
          // After pending tools are budgeted, loop may continue once if strategy allows
          [ev.runStarted(), ev.textContent('done'), ev.runFinished('stop')],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Resume with many pending tools' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'pending_0',
                type: 'function' as const,
                function: { name: 'repeater', arguments: '{}' },
              },
              {
                id: 'pending_1',
                type: 'function' as const,
                function: { name: 'repeater', arguments: '{}' },
              },
              {
                id: 'pending_2',
                type: 'function' as const,
                function: { name: 'repeater', arguments: '{}' },
              },
              {
                id: 'pending_3',
                type: 'function' as const,
                function: { name: 'repeater', arguments: '{}' },
              },
              {
                id: 'pending_4',
                type: 'function' as const,
                function: { name: 'repeater', arguments: '{}' },
              },
            ],
          },
        ],
        tools: [serverTool('repeater', executeSpy)],
        middleware: [toolCallBudget({ maxPerTurn: 2 })],
        agentLoopStrategy: (state) => {
          strategyToolCount = state.toolCallCount
          return state.iterationCount < 1
        },
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Only first 2 of 5 pending tools execute
      expect(executeSpy).toHaveBeenCalledTimes(2)

      const skipped = chunks.filter((c) => {
        if (c.type !== 'TOOL_CALL_RESULT') return false
        const content = (c as { content?: unknown }).content
        return (
          typeof content === 'string' &&
          content.includes('exceeded maxToolCallsPerTurn')
        )
      })
      expect(skipped.length).toBe(3)

      // Seeded pending tools are counted toward the strategy budget
      expect(strategyToolCount).toBe(5)

      // Strategy may allow one model turn after pending tools complete
      expect(calls.length).toBeLessThanOrEqual(1)
    })
  })

  // ==========================================================================
  // Abort handling
  // ==========================================================================
  describe('abort handling', () => {
    it('should stop streaming when abort is called', async () => {
      const abortController = new AbortController()
      let chunkCount = 0

      const { adapter } = createMockAdapter({
        chatStreamFn: () => {
          return (async function* () {
            yield ev.runStarted()
            yield ev.textStart()
            yield ev.textContent('Hello')
            // Abort after first content chunk is consumed
            yield ev.textContent(' world')
            yield ev.textContent(' more')
            yield ev.textEnd()
            yield ev.runFinished('stop')
          })()
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        abortController,
      })

      const chunks: Array<StreamChunk> = []
      for await (const c of stream as AsyncIterable<StreamChunk>) {
        chunks.push(c)
        chunkCount++
        if (chunkCount === 3) {
          // Abort after receiving RUN_STARTED, TEXT_MESSAGE_START, first TEXT_MESSAGE_CONTENT
          abortController.abort()
        }
      }

      // Should have stopped early - not all 7 chunks received
      expect(chunks.length).toBeLessThan(7)
    })
  })

  // ==========================================================================
  // Error handling
  // ==========================================================================
  describe('error handling', () => {
    it('fails closed on a file source before the adapter call', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })

      await expect(
        collectChunks(
          chat({
            threadId: 'thread-1',
            adapter,
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'document',
                    source: { type: 'file', value: 'file-abc' },
                  },
                ],
              },
            ],
          }) as AsyncIterable<StreamChunk>,
        ),
      ).rejects.toThrow("{ type: 'file' }")
      expect(calls).toHaveLength(0)
    })

    it('should yield RUN_ERROR and stop the loop', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Starting...'),
            ev.runError('API rate limited'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // RUN_ERROR should be in the chunks
      const errorChunks = chunks.filter((c) => c.type === 'RUN_ERROR')
      expect(errorChunks).toHaveLength(1)
      expect((errorChunks[0] as any).message).toBe('API rate limited')
    })

    it('should not continue the agent loop after RUN_ERROR', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.runError('Fatal error')],
          // This should never be called
          [
            ev.runStarted(),
            ev.textContent('Should not happen'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      // Only first adapter call should happen
      expect(calls).toHaveLength(1)
    })
  })

  // ==========================================================================
  // Structured output
  // ==========================================================================
  describe('structured output', () => {
    it('should run agentic loop then call adapter.structuredOutput', async () => {
      const structuredOutputSpy = vi.fn().mockResolvedValue({
        data: { name: 'Alice', age: 30 },
        rawText: '{"name":"Alice","age":30}',
      })

      const { adapter } = createMockAdapter({
        iterations: [
          // Agentic loop runs first
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Generating...'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
        structuredOutput: structuredOutputSpy,
      })

      // Use a plain JSON Schema (not Standard Schema) so no validation step
      const result = await chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Generate a person' }],
        outputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            age: { type: 'number' },
          },
        } as any,
      })

      expect(structuredOutputSpy).toHaveBeenCalledTimes(1)
      expect(result).toEqual({ name: 'Alice', age: 30 })
    })

    it('should pass final messages to structuredOutput after tool execution', async () => {
      const structuredOutputSpy = vi.fn().mockResolvedValue({
        data: { summary: 'Weather is 72F' },
        rawText: '{"summary":"Weather is 72F"}',
      })

      const { adapter } = createMockAdapter({
        iterations: [
          // First: tool call
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'getWeather'),
            ev.toolArgs('call_1', '{"city":"NYC"}'),
            ev.runFinished('tool_calls'),
          ],
          // Second: final text
          [ev.runStarted(), ev.textContent('Done.'), ev.runFinished('stop')],
        ],
        structuredOutput: structuredOutputSpy,
      })

      await chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Summarize weather' }],
        tools: [serverTool('getWeather', () => ({ temp: 72 }))],
        outputSchema: {
          type: 'object',
          properties: { summary: { type: 'string' } },
        } as any,
      })

      // structuredOutput should have been called with messages that include tool results
      const structuredCall = structuredOutputSpy.mock.calls[0]![0]
      const messages = structuredCall.chatOptions.messages
      const toolMsg = messages.find((m: any) => m.role === 'tool')
      expect(toolMsg).toBeDefined()
    })
  })

  // ==========================================================================
  // Thinking/step events
  // ==========================================================================
  describe('thinking/step events', () => {
    it.each([
      {
        label: 'a tool turn with no text, then a text answer',
        responses: [
          { toolCalls: [{ id: 'c-1', name: 'echo', input: {} }] },
          { text: 'Done.' },
        ],
        ids: ['c-1', 'run-1-text'],
      },
      {
        label: 'thinking in both calls under one reasoning id',
        responses: [
          {
            thinking: 'A.',
            toolCalls: [{ id: 'c-1', name: 'echo', input: {} }],
          },
          { thinking: 'B.' },
        ],
        ids: ['run-1-thinking', 'run-1-thinking-2'],
      },
    ])(
      'names unnamed turns the same live and stored: $label',
      async ({ responses, ids }) => {
        // fakeText names no tool-call parent and reuses its reasoning id.
        const adapter = fakeText()
        adapter.setResponses(responses)
        const processor = new StreamProcessor()
        let stored: Array<ModelMessage> = []
        for await (const chunk of chat({
          threadId: 'thread-1',
          runId: 'run-1',
          adapter,
          messages: [{ role: 'user', content: 'Go' }],
          tools: [serverTool('echo', () => 'ok')],
          middleware: [
            defineChatMiddleware({
              onFinish(ctx) {
                stored = [...ctx.messages]
              },
            }),
          ],
        }))
          processor.processChunk(chunk)

        const assistantIds = (messages: Array<{ role: string; id?: string }>) =>
          messages.filter((m) => m.role === 'assistant').map((m) => m.id)
        expect(assistantIds(processor.getMessages())).toEqual(ids)
        expect(assistantIds(stored)).toEqual(ids)
      },
    )

    it('gives an answer that is only thinking the id of its reasoning message, live and stored', async () => {
      // No text names the message, so both sides use the reasoning id.
      const adapter = fakeText()
      adapter.setResponses([{ thinking: 'Hmm.' }])
      const processor = new StreamProcessor()
      let stored: Array<ModelMessage> = []
      for await (const chunk of chat({
        threadId: 'thread-1',
        runId: 'run-1',
        adapter,
        messages: [{ role: 'user', content: 'Think' }],
        middleware: [
          defineChatMiddleware({
            onFinish(ctx) {
              stored = [...ctx.messages]
            },
          }),
        ],
      }))
        processor.processChunk(chunk)

      const id = (messages: Array<{ role: string; id?: string }>) =>
        messages.findLast((m) => m.role === 'assistant')?.id
      expect(id(processor.getMessages())).toBe('run-1-thinking')
      expect(id(stored)).toBe('run-1-thinking')
    })

    it("drops the adapter's step events and sends one step for the model call", async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.stepFinished('Let me think'),
            ev.stepFinished(' about this...'),
            ev.textStart(),
            ev.textContent('Answer!'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Think about it' }],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // chat() owns the step boundaries: one step per model call.
      const steps = chunks.flatMap((c) =>
        c.type === EventType.STEP_STARTED || c.type === EventType.STEP_FINISHED
          ? [`${c.type} ${c.stepName}`]
          : [],
      )
      expect(steps).toEqual([
        'STEP_STARTED model-call-1',
        'STEP_FINISHED model-call-1',
      ])
    })

    it('should preserve REASONING content in terminal message history', async () => {
      let messages: ReadonlyArray<ModelMessage> = []
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.stepStarted('think-1'),
            chunk(EventType.REASONING_MESSAGE_CONTENT, {
              messageId: 'think-1',
              delta: 'Let me think.',
            }),
            ev.textStart(),
            ev.textContent('Answer!'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Think about it' }],
          middleware: [
            defineChatMiddleware({
              name: 'capture-message-history',
              onFinish(ctx) {
                messages = ctx.messages
              },
            }),
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(messages.at(-1)).toMatchObject({
        role: 'assistant',
        content: 'Answer!',
        thinking: [{ content: 'Let me think.' }],
      })
    })
  })

  // ==========================================================================
  // createChatOptions helper
  // ==========================================================================
  describe('createChatOptions', () => {
    it('should return the same options object (passthrough)', () => {
      const { adapter } = createMockAdapter({})

      const options = createChatOptions({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hello' }],
        modelOptions: { temperature: 0.7 },
      })

      expect(options.adapter).toBe(adapter)
      expect(options.modelOptions).toEqual({ temperature: 0.7 })
      expect(options.messages).toEqual([{ role: 'user', content: 'Hello' }])
    })
  })

  // ==========================================================================
  // Multi-iteration agent loop
  // ==========================================================================
  describe('multi-iteration agent loop', () => {
    it('should handle two sequential tool call iterations', async () => {
      const tool1Spy = vi.fn().mockReturnValue({ result: 'data1' })
      const tool2Spy = vi.fn().mockReturnValue({ result: 'data2' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          // Iteration 1: first tool call
          [
            ev.runStarted(),
            ev.toolStart('call_1', 'tool1'),
            ev.toolArgs('call_1', '{}'),
            ev.runFinished('tool_calls'),
          ],
          // Iteration 2: second tool call
          [
            ev.runStarted(),
            ev.toolStart('call_2', 'tool2'),
            ev.toolArgs('call_2', '{}'),
            ev.runFinished('tool_calls'),
          ],
          // Iteration 3: final text
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('All done.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Do two things' }],
        tools: [serverTool('tool1', tool1Spy), serverTool('tool2', tool2Spy)],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(tool1Spy).toHaveBeenCalledTimes(1)
      expect(tool2Spy).toHaveBeenCalledTimes(1)
      expect(calls).toHaveLength(3)
    })

    it('should preserve signed thinking in continuation message history after a tool call', async () => {
      const toolSpy = vi.fn().mockReturnValue({ result: 'inventory' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.stepStarted('think-1'),
            chunk(EventType.REASONING_MESSAGE_CONTENT, {
              messageId: 'reasoning-1',
              delta: 'Need ',
            }),
            chunk(EventType.REASONING_MESSAGE_CONTENT, {
              messageId: 'reasoning-1',
              delta: 'inventory.',
            }),
            ev.toolStart('call_1', 'getInventory'),
            ev.toolArgs('call_1', '{}'),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Inventory loaded.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Check inventory' }],
        tools: [serverTool('getInventory', toolSpy)],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(toolSpy).toHaveBeenCalledTimes(1)
      expect(calls).toHaveLength(2)

      const continuationMessages = calls[1]!.messages as Array<any>
      const assistantToolMessage = continuationMessages.find(
        (message) =>
          message.role === 'assistant' &&
          message.toolCalls?.[0]?.id === 'call_1',
      )

      expect(assistantToolMessage?.thinking).toEqual([
        { content: 'Need inventory.' },
      ])
      expect(assistantToolMessage?.id).toBeTruthy()
      expect(assistantToolMessage?.createdAt).toBeInstanceOf(Date)
    })

    it('stamps the stream messageId on an assistant tool-call turn', async () => {
      const toolSpy = vi.fn().mockReturnValue({ result: 'inventory' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart('stream-assistant'),
            {
              ...ev.toolStart('call_1', 'getInventory'),
              parentMessageId: 'stream-assistant',
            },
            ev.toolArgs('call_1', '{}'),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart('stream-final'),
            ev.textContent('Inventory loaded.'),
            ev.textEnd('stream-final'),
            ev.runFinished('stop'),
          ],
        ],
      })

      await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Check inventory' }],
          tools: [serverTool('getInventory', toolSpy)],
        }) as AsyncIterable<StreamChunk>,
      )

      const assistantToolMessage = calls[1]!.messages.find(
        (message: ModelMessage) =>
          message.role === 'assistant' &&
          message.toolCalls?.[0]?.id === 'call_1',
      )

      expect(assistantToolMessage?.id).toBe('stream-assistant')
      expect(assistantToolMessage?.createdAt).toBeInstanceOf(Date)
    })

    it('stamps createdAt at TEXT_MESSAGE_START, not at iteration start', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))

      try {
        let call = 0
        const { adapter, calls } = createMockAdapter({
          chatStreamFn: async function* () {
            call += 1
            if (call === 1) {
              yield ev.runStarted()
              await vi.advanceTimersByTimeAsync(5_000)
              yield ev.textStart('stream-assistant')
              yield {
                ...ev.toolStart('call_1', 'getInventory'),
                parentMessageId: 'stream-assistant',
              }
              yield ev.toolArgs('call_1', '{}')
              yield ev.runFinished('tool_calls')
              return
            }
            yield ev.runStarted()
            yield ev.textStart('stream-final')
            yield ev.textContent('done')
            yield ev.textEnd('stream-final')
            yield ev.runFinished('stop')
          },
        })

        await collectChunks(
          chat({
            threadId: 'thread-1',
            adapter,
            messages: [{ role: 'user', content: 'Check inventory' }],
            tools: [serverTool('getInventory', () => ({ result: 'ok' }))],
          }) as AsyncIterable<StreamChunk>,
        )

        const assistantToolMessage = calls[1]!.messages.find(
          (message: ModelMessage) =>
            message.role === 'assistant' &&
            message.toolCalls?.[0]?.id === 'call_1',
        )

        expect(assistantToolMessage?.createdAt).toEqual(
          new Date('2026-01-01T00:00:05.000Z'),
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('stamps createdAt when the model call starts, for a turn that names no message', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))

      try {
        let call = 0
        const { adapter, calls } = createMockAdapter({
          chatStreamFn: async function* () {
            call += 1
            if (call === 1) {
              // The provider answers 5 seconds after chat() begins the turn.
              await vi.advanceTimersByTimeAsync(5_000)
              yield ev.runStarted()
              yield ev.toolStart('call_1', 'getInventory')
              yield ev.toolArgs('call_1', '{}')
              yield ev.runFinished('tool_calls')
              return
            }
            yield ev.runStarted()
            yield ev.textStart('stream-final')
            yield ev.textContent('done')
            yield ev.textEnd('stream-final')
            yield ev.runFinished('stop')
          },
        })

        await collectChunks(
          chat({
            threadId: 'thread-1',
            adapter,
            messages: [{ role: 'user', content: 'Check inventory' }],
            tools: [serverTool('getInventory', () => ({ result: 'ok' }))],
          }) as AsyncIterable<StreamChunk>,
        )

        const assistantToolMessage = calls[1]!.messages.find(
          (message: ModelMessage) =>
            message.role === 'assistant' &&
            message.toolCalls?.[0]?.id === 'call_1',
        )

        expect(assistantToolMessage?.createdAt).toEqual(
          new Date('2026-01-01T00:00:05.000Z'),
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('should execute tool calls from spec TOOL_CALL_START toolCallName', async () => {
      const toolSpy = vi.fn().mockReturnValue({ result: 'inventory' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            chunk(EventType.TOOL_CALL_START, {
              toolCallId: 'call_1',
              toolCallName: 'getInventory',
            }),
            ev.toolArgs('call_1', '{}'),
            ev.toolEnd('call_1', 'getInventory'),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Inventory loaded.'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Check inventory' }],
        tools: [serverTool('getInventory', toolSpy)],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(toolSpy).toHaveBeenCalledTimes(1)
      expect(calls).toHaveLength(2)
    })
  })

  // ==========================================================================
  // Edge cases
  // ==========================================================================
  describe('edge cases', () => {
    it('should handle empty messages array', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Hello'), ev.runFinished('stop')],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      expect(chunks.length).toBeGreaterThan(0)
    })

    it('should handle adapter yielding no chunks', async () => {
      const { adapter } = createMockAdapter({
        iterations: [[]],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      // Should complete without error even with empty stream
      expect(chunks).toHaveLength(0)
    })

    it('should pass modelOptions through to adapter', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.runFinished('stop')]],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        modelOptions: { customParam: 'value' } as any,
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)
      expect(calls[0]!.modelOptions).toEqual({ customParam: 'value' })
    })

    it('should handle TEXT_MESSAGE_CONTENT with content field', async () => {
      const { adapter } = createMockAdapter({
        chatStreamFn: () => {
          return (async function* () {
            yield ev.runStarted()
            yield ev.textStart()
            // Include the optional content field
            yield {
              type: 'TEXT_MESSAGE_CONTENT',
              messageId: 'msg-1',
              delta: 'Hello',
              content: 'Hello',
              timestamp: Date.now(),
            } as StreamChunk
            yield ev.textEnd()
            yield ev.runFinished('stop')
          })()
        },
      })

      const result = await chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        stream: false,
      })

      expect(result.text).toBe('Hello')
    })
  })

  // ==========================================================================
  // Lazy tool discovery
  // ==========================================================================
  describe('lazy tool discovery', () => {
    it('should create discovery tool when lazy tools are provided', async () => {
      const weatherExecute = vi.fn().mockReturnValue({ temp: 72 })

      let callCount = 0
      const { adapter, calls } = createMockAdapter({
        chatStreamFn: (opts: any) => {
          callCount++
          const toolNames = opts.tools?.map((t: any) => t.name) || []

          if (callCount === 1) {
            // First call: only discovery tool available, LLM discovers getWeather
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('call_disc', '__lazy__tool__discovery__')
              yield ev.toolArgs(
                'call_disc',
                JSON.stringify({ toolNames: ['getWeather'] }),
              )
              yield ev.toolEnd('call_disc', '__lazy__tool__discovery__', {
                input: { toolNames: ['getWeather'] },
              })
              yield ev.runFinished('tool_calls')
            })()
          } else if (callCount === 2 && toolNames.includes('getWeather')) {
            // Second call: getWeather is now available, LLM calls it
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('call_weather', 'getWeather')
              yield ev.toolArgs('call_weather', '{"city":"NYC"}')
              yield ev.toolEnd('call_weather', 'getWeather', {
                input: { city: 'NYC' },
              })
              yield ev.runFinished('tool_calls')
            })()
          } else {
            // Third call: final text after tool execution
            return (async function* () {
              yield ev.runStarted()
              yield ev.textStart()
              yield ev.textContent('It is 72F in NYC.')
              yield ev.textEnd()
              yield ev.runFinished('stop')
            })()
          }
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather in NYC?' }],
        tools: [lazyServerTool('getWeather', weatherExecute)],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // First adapter call should have __lazy__tool__discovery__ but NOT getWeather
      const firstCallToolNames = (calls[0] as any).tools.map((t: any) => t.name)
      expect(firstCallToolNames).toContain('__lazy__tool__discovery__')
      expect(firstCallToolNames).not.toContain('getWeather')

      // Second adapter call should have getWeather (after discovery)
      const secondCallToolNames = (calls[1] as any).tools.map(
        (t: any) => t.name,
      )
      expect(secondCallToolNames).toContain('getWeather')

      // TOOL_CALL_END chunks should exist for both discovery and getWeather
      const toolEndChunks = chunks.filter((c) => c.type === 'TOOL_CALL_END')
      expect(toolEndChunks.length).toBeGreaterThanOrEqual(2)

      // getWeather should have been executed
      expect(weatherExecute).toHaveBeenCalledTimes(1)
    })

    it('should work with mix of eager and lazy tools', async () => {
      const eagerExecute = vi.fn().mockReturnValue({ result: 'eager' })
      const lazyExecute = vi.fn().mockReturnValue({ result: 'lazy' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Hello'), ev.runFinished('stop')],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        tools: [
          serverTool('eagerTool', eagerExecute),
          lazyServerTool('lazyTool', lazyExecute),
        ],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      // First adapter call should have eager tool + discovery tool, but NOT lazyTool
      const firstCallToolNames = (calls[0] as any).tools.map((t: any) => t.name)
      expect(firstCallToolNames).toContain('eagerTool')
      expect(firstCallToolNames).toContain('__lazy__tool__discovery__')
      expect(firstCallToolNames).not.toContain('lazyTool')
    })

    it('should handle undiscovered lazy tool call with self-correcting error', async () => {
      const weatherExecute = vi.fn().mockReturnValue({ temp: 72 })

      let callCount = 0
      const { adapter } = createMockAdapter({
        chatStreamFn: (opts: any) => {
          callCount++
          const toolNames = opts.tools?.map((t: any) => t.name) || []

          if (callCount === 1) {
            // First call: LLM tries to call getWeather without discovering it
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('call_weather_bad', 'getWeather')
              yield ev.toolArgs('call_weather_bad', '{"city":"NYC"}')
              yield ev.runFinished('tool_calls')
            })()
          } else if (callCount === 2) {
            // Second call: LLM discovers getWeather
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('call_disc', '__lazy__tool__discovery__')
              yield ev.toolArgs(
                'call_disc',
                JSON.stringify({ toolNames: ['getWeather'] }),
              )
              yield ev.runFinished('tool_calls')
            })()
          } else if (callCount === 3 && toolNames.includes('getWeather')) {
            // Third call: LLM now calls getWeather successfully
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('call_weather_ok', 'getWeather')
              yield ev.toolArgs('call_weather_ok', '{"city":"NYC"}')
              yield ev.runFinished('tool_calls')
            })()
          } else {
            // Fourth call: final text
            return (async function* () {
              yield ev.runStarted()
              yield ev.textStart()
              yield ev.textContent('72F in NYC')
              yield ev.textEnd()
              yield ev.runFinished('stop')
            })()
          }
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather in NYC?' }],
        tools: [lazyServerTool('getWeather', weatherExecute)],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // The first tool call result should contain a "must be discovered first" error
      // TOOL_CALL_RESULT carries the content (TOOL_CALL_END's result is stripped by middleware)
      const toolResultChunks = chunks.filter(
        (c) => c.type === 'TOOL_CALL_RESULT',
      ) as Array<any>
      const errorResult = toolResultChunks.find(
        (c: any) => c.content && c.content.includes('must be discovered first'),
      )
      expect(errorResult).toBeDefined()

      // Eventually getWeather should be executed successfully
      expect(weatherExecute).toHaveBeenCalledTimes(1)
    })

    it('should not create discovery tool when no lazy tools exist', async () => {
      const executeSpy = vi.fn().mockReturnValue({ result: 'ok' })

      const { adapter, calls } = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Hi'), ev.runFinished('stop')],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        tools: [serverTool('normalTool', executeSpy)],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      // No __lazy__tool__discovery__ should appear in the tools sent to the adapter
      const toolNames = (calls[0] as any).tools.map((t: any) => t.name)
      expect(toolNames).not.toContain('__lazy__tool__discovery__')
      expect(toolNames).toContain('normalTool')
    })

    it('should not error when the model re-requests discovery after all lazy tools are discovered (#788)', async () => {
      const weatherExecute = vi.fn().mockReturnValue({ temp: 72 })
      const toolNamesPerCall: Array<Array<string>> = []

      let callCount = 0
      const { adapter } = createMockAdapter({
        chatStreamFn: (opts: any) => {
          callCount++
          toolNamesPerCall.push((opts.tools ?? []).map((t: any) => t.name))

          if (callCount === 1) {
            // Discover the only lazy tool -> all discovered, so the discovery
            // tool is dropped from the advertised set.
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('c1', DISCOVERY_TOOL_NAME)
              yield ev.toolArgs(
                'c1',
                JSON.stringify({ toolNames: ['getWeather'] }),
              )
              yield ev.runFinished('tool_calls')
            })()
          } else if (callCount === 2) {
            // Model overlooks that getWeather is already available and asks to
            // discover it again, even though the discovery tool is no longer
            // advertised.
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('c2', DISCOVERY_TOOL_NAME)
              yield ev.toolArgs(
                'c2',
                JSON.stringify({ toolNames: ['getWeather'] }),
              )
              yield ev.runFinished('tool_calls')
            })()
          }
          return (async function* () {
            yield ev.runStarted()
            yield ev.textStart()
            yield ev.textContent('done')
            yield ev.textEnd()
            yield ev.runFinished('stop')
          })()
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather?' }],
        tools: [lazyServerTool('getWeather', weatherExecute)],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // The discovery tool was removed from the advertised set on the 2nd call,
      // proving we fixed execution without re-advertising it.
      expect(toolNamesPerCall[1]).not.toContain(DISCOVERY_TOOL_NAME)
      expect(toolNamesPerCall[1]).toContain('getWeather')

      // Re-requesting discovery must NOT produce an "Unknown tool" error.
      const toolResults = chunks.filter(
        (c) => c.type === 'TOOL_CALL_RESULT',
      ) as Array<any>
      const unknownToolError = toolResults.find(
        (c: any) =>
          typeof c.content === 'string' && c.content.includes('Unknown tool'),
      )
      expect(unknownToolError).toBeUndefined()

      // The run progressed past the re-discovery turn to the final answer.
      const text = chunks
        .filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
        .map((c: any) => c.delta)
        .join('')
      expect(text).toContain('done')
    })

    it('should handle a discovery call batched with an already-available tool in one turn', async () => {
      const lazyAExecute = vi.fn().mockReturnValue({ a: 1 })
      const lazyBExecute = vi.fn().mockReturnValue({ b: 2 })
      const toolNamesPerCall: Array<Array<string>> = []

      let callCount = 0
      const { adapter } = createMockAdapter({
        chatStreamFn: (opts: any) => {
          callCount++
          toolNamesPerCall.push((opts.tools ?? []).map((t: any) => t.name))

          if (callCount === 1) {
            // Discover lazyA only (lazyB stays undiscovered).
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('d1', DISCOVERY_TOOL_NAME)
              yield ev.toolArgs('d1', JSON.stringify({ toolNames: ['lazyA'] }))
              yield ev.runFinished('tool_calls')
            })()
          } else if (callCount === 2) {
            // One batch: call the already-discovered lazyA AND discover lazyB.
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('a1', 'lazyA')
              yield ev.toolArgs('a1', '{}')
              yield ev.toolStart('d2', DISCOVERY_TOOL_NAME)
              yield ev.toolArgs('d2', JSON.stringify({ toolNames: ['lazyB'] }))
              yield ev.runFinished('tool_calls')
            })()
          } else if (callCount === 3) {
            // lazyB is now available -> call it.
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('b1', 'lazyB')
              yield ev.toolArgs('b1', '{}')
              yield ev.runFinished('tool_calls')
            })()
          }
          return (async function* () {
            yield ev.runStarted()
            yield ev.textStart()
            yield ev.textContent('ok')
            yield ev.textEnd()
            yield ev.runFinished('stop')
          })()
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'go' }],
        tools: [
          lazyServerTool('lazyA', lazyAExecute),
          lazyServerTool('lazyB', lazyBExecute),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      // lazyA executed despite sharing a batch with a discovery call.
      expect(lazyAExecute).toHaveBeenCalledTimes(1)
      // lazyB became available after the batched discovery and executed.
      expect(toolNamesPerCall[2]).toContain('lazyB')
      expect(lazyBExecute).toHaveBeenCalledTimes(1)

      const toolResults = chunks.filter(
        (c) => c.type === 'TOOL_CALL_RESULT',
      ) as Array<any>
      const unknownToolError = toolResults.find(
        (c: any) =>
          typeof c.content === 'string' && c.content.includes('Unknown tool'),
      )
      expect(unknownToolError).toBeUndefined()
    })

    const discoveryHistory = (
      toolNames: Array<string>,
    ): Array<ModelMessage> => [
      { role: 'user', content: 'Discover tools' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'disc_prior_1',
            type: 'function',
            function: {
              name: DISCOVERY_TOOL_NAME,
              arguments: JSON.stringify({ toolNames }),
            },
          },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'disc_prior_1',
        content: JSON.stringify({
          tools: toolNames.map((name) => ({ name, description: name })),
        }),
      },
      { role: 'assistant', content: 'Ready.' },
    ]

    it('should restore lazy tools discovered in history loaded by init onConfig', async () => {
      const lookupExecute = vi.fn().mockReturnValue({ records: ['a', 'b'] })
      const offeredPerCall: Array<Array<string>> = []
      let beforeModelToolNames: Array<string> = []
      let callCount = 0

      const { adapter } = createMockAdapter({
        chatStreamFn: (opts: any) => {
          callCount++
          offeredPerCall.push((opts.tools ?? []).map((t: any) => t.name))
          if (callCount === 1) {
            return (async function* () {
              yield ev.runStarted()
              yield ev.toolStart('c1', 'lookup_records')
              yield ev.toolArgs('c1', '{}')
              yield ev.runFinished('tool_calls')
            })()
          }
          return (async function* () {
            yield ev.runStarted()
            yield ev.textStart()
            yield ev.textContent('done')
            yield ev.textEnd()
            yield ev.runFinished('stop')
          })()
        },
      })

      const stream = chat({
        threadId: 'thread-init-lazy',
        adapter,
        messages: [{ role: 'user', content: 'Run lookup' }],
        tools: [lazyServerTool('lookup_records', lookupExecute)],
        middleware: [
          {
            name: 'load-history',
            onConfig: (ctx, config) => {
              if (ctx.phase === 'init') {
                return {
                  messages: [
                    ...discoveryHistory(['lookup_records']),
                    ...config.messages,
                  ],
                }
              }
              beforeModelToolNames = config.tools.map((t) => t.name)
              return undefined
            },
          },
        ],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(offeredPerCall[0]).toContain('lookup_records')
      expect(offeredPerCall[0]).not.toContain(DISCOVERY_TOOL_NAME)
      expect(beforeModelToolNames).toContain('lookup_records')
      expect(lookupExecute).toHaveBeenCalledTimes(1)
    })
  })

  // ==========================================================================
  // AG-UI spec compliance (threadId, strip middleware)
  // ==========================================================================
  describe('AG-UI spec compliance', () => {
    it('should pass through adapter-generated threadId on RUN_STARTED and RUN_FINISHED events', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Hi'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        adapter,
        messages: [{ role: 'user', content: 'Hello' }],
        threadId: 'my-thread-id',
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      const runStarted = chunks.find((c) => c.type === 'RUN_STARTED')
      expect(runStarted).toBeDefined()
      expect((runStarted as any).threadId).toBe('thread-1')

      const runFinished = chunks.find((c) => c.type === 'RUN_FINISHED')
      expect(runFinished).toBeDefined()
      expect((runFinished as any).threadId).toBe('thread-1')
    })

    it('should keep spec toolCallName on TOOL_CALL_START', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.toolStart('tc-1', 'get_weather'),
            ev.toolArgs('tc-1', '{}'),
            ev.toolEnd('tc-1', 'get_weather', {
              input: {},
              result: '{}',
            }),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Done'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather' }],
        tools: [serverTool('get_weather', () => ({ temp: 72 }))],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      const toolStartChunks = chunks.filter((c) => c.type === 'TOOL_CALL_START')
      for (const toolStart of toolStartChunks) {
        expect(toolStart.toolCallName).toBe('get_weather')
      }
    })

    it('should keep finishReason on RUN_FINISHED events', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Hi'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hello' }],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      const runFinished = chunks.find((c) => c.type === 'RUN_FINISHED')
      expect(runFinished).toBeDefined()
      expect(runFinished).not.toHaveProperty('finishReason')
      expect(tanstackMetadata(runFinished)?.finishReason).toBe('stop')
    })

    it('yields spec RUN_FINISHED usage[] and still calls onUsage with TokenUsage', async () => {
      const onUsage = vi.fn()
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Hi'),
            ev.textEnd(),
            {
              type: EventType.RUN_FINISHED,
              runId: 'run-1',
              threadId: 'thread-1',
              timestamp: Date.now(),
              finishReason: 'stop',
              model: 'test-model',
              usage: {
                promptTokens: 10,
                completionTokens: 5,
                totalTokens: 15,
              },
            },
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Hello' }],
          middleware: [{ name: 'capture-usage', onUsage }],
        }) as AsyncIterable<StreamChunk>,
      )

      const runFinished = chunks.find((c) => c.type === 'RUN_FINISHED')
      expect(runFinished).toBeDefined()
      expect(runFinished).not.toHaveProperty('model')
      expect(runFinished).not.toHaveProperty('finishReason')
      expect(runFinished?.usage).toEqual({
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
      })
      expect(onUsage).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ promptTokens: 10 }),
      )
    })

    it('should emit TOOL_CALL_RESULT events during agent loop', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.toolStart('tc-1', 'get_weather'),
            ev.toolArgs('tc-1', '{}'),
            ev.toolEnd('tc-1', 'get_weather', { input: {} }),
            ev.runFinished('tool_calls'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('72F'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather?' }],
        tools: [serverTool('get_weather', () => ({ temp: 72 }))],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)

      const resultChunks = chunks.filter((c) => c.type === 'TOOL_CALL_RESULT')
      expect(resultChunks.length).toBeGreaterThanOrEqual(1)
      expect((resultChunks[0] as any).toolCallId).toBe('tc-1')
      expect((resultChunks[0] as any).content).toContain('72')
      // model is kept (passthrough allows extra fields)
      expect((resultChunks[0] as any).toolCallId).toBeDefined()
    })
  })

  describe('generic interrupts', () => {
    it('emits one afterModel interrupt terminal and stores continuation state', async () => {
      const review = defineInterrupt({
        id: 'review-plan',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Plan'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          interrupts: [review],
          middleware: [
            defineChatMiddleware({
              onInterruptBoundary(ctx) {
                if (ctx.phase !== 'afterModel') return
                return {
                  interrupts: [
                    review.interrupt({
                      key: 'turn-1',
                      reason: 'review',
                      message: 'Review the plan',
                    }),
                  ],
                }
              },
            }),
          ],
          messages: [{ role: 'user', content: 'Make a plan' }],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(calls).toHaveLength(1)
      expect(
        chunks.some(
          (chunk) =>
            chunk.type === EventType.TEXT_MESSAGE_CONTENT &&
            'delta' in chunk &&
            chunk.delta === 'Plan',
        ),
      ).toBe(true)
      const terminal = expectSingleRunFinished(chunks)
      expect(terminal.outcome).toMatchObject({
        type: 'interrupt',
        interrupts: [
          {
            reason: 'review',
            message: 'Review the plan',
          },
        ],
      })
      expect(
        chunks.findIndex((chunk) => chunk.type === EventType.MESSAGES_SNAPSHOT),
      ).toBeLessThan(
        chunks.findIndex((chunk) => chunk.type === EventType.RUN_FINISHED),
      )
      expect(
        chunks.some((chunk) => chunk.type === EventType.STATE_SNAPSHOT),
      ).toBe(false)
    })

    it('rehydrates a transformed display payload on ephemeral resume', async () => {
      const review = defineInterrupt({
        id: 'review-plan',
        payloadSchema: z.string().transform((value) => value.length),
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const observed: Array<unknown> = []
      const middleware = defineChatMiddleware({
        onInterruptBoundary(ctx) {
          if (ctx.parentRunId) return
          if (ctx.phase !== 'afterModel') return
          return {
            interrupts: [
              review.interrupt({
                key: 'turn-1',
                reason: 'review',
                message: 'Review the plan',
                payload: 'hello',
              }),
            ],
          }
        },
        onInterruptResolution(_ctx, resolutions) {
          observed.push(
            ...resolutions
              .for(review)
              .map((resolution) => resolution.request.payload),
          )
          return { toolResume: 'continue' }
        },
      })
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Plan'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Continued'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const first = await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [middleware],
          messages: [{ role: 'user', content: 'Make a plan' }],
          threadId: 'thread-transform',
          runId: 'run-transform',
        }) as AsyncIterable<StreamChunk>,
      )
      const interrupt = expectSingleRunFinished(first).outcome
      if (interrupt?.type !== 'interrupt') {
        throw new Error('Expected afterModel interrupt')
      }
      const paused = interrupt.interrupts[0]
      if (!paused) throw new Error('Expected interrupt id')
      const continuation = genericInterruptContinuationFromDescriptor(paused)
      if (!continuation) {
        throw new Error('Expected generic continuation metadata')
      }

      const resume = await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [middleware],
          messages: [{ role: 'user', content: 'Make a plan' }],
          threadId: 'thread-transform',
          runId: 'run-transform-resume',
          parentRunId: 'run-transform',
          resume: [
            {
              interruptId: paused.id,
              status: 'resolved',
              payload: { approved: true },
              metadata: wrapGenericInterruptContinuation(continuation),
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(calls).toHaveLength(2)
      expect(observed).toEqual([5])
      expect(
        resume.some((chunk) => chunk.type === EventType.RUN_FINISHED),
      ).toBe(true)
    })

    it('rejects an ephemeral continuation whose schema hash drifted', async () => {
      const review = defineInterrupt({
        id: 'review-plan',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('Plan'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })
      const middleware = defineChatMiddleware({
        onInterruptBoundary(ctx) {
          if (ctx.phase !== 'afterModel') return
          return {
            interrupts: [
              review.interrupt({
                key: 'turn-1',
                reason: 'review',
                message: 'Review the plan',
              }),
            ],
          }
        },
      })

      const first = await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [middleware],
          messages: [{ role: 'user', content: 'Make a plan' }],
          threadId: 'thread-stale',
          runId: 'run-stale',
        }) as AsyncIterable<StreamChunk>,
      )
      const interrupt = expectSingleRunFinished(first).outcome
      if (interrupt?.type !== 'interrupt') {
        throw new Error('Expected afterModel interrupt')
      }
      const paused = interrupt.interrupts[0]
      if (!paused) throw new Error('Expected interrupt id')
      const continuation = genericInterruptContinuationFromDescriptor(paused)
      if (!continuation) {
        throw new Error('Expected generic continuation metadata')
      }

      const resume = await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [middleware],
          messages: [{ role: 'user', content: 'Make a plan' }],
          threadId: 'thread-stale',
          runId: 'run-stale-resume',
          parentRunId: 'run-stale',
          resume: [
            {
              interruptId: paused.id,
              status: 'resolved',
              payload: { approved: true },
              metadata: wrapGenericInterruptContinuation({
                ...continuation,
                responseSchemaHash: 'sha256:drifted',
              }),
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(calls).toHaveLength(1)
      expect(resume.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
        true,
      )
    })

    it('starts a synthetic run before a beforeModel interrupt', async () => {
      const review = defineInterrupt({
        id: 'before-model-lifecycle',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const { adapter, calls } = createMockAdapter({ iterations: [] })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          interrupts: [review],
          runId: 'before-model-run',
          middleware: [
            defineChatMiddleware({
              onInterruptBoundary(ctx) {
                if (ctx.phase !== 'beforeModel') return
                return {
                  interrupts: [
                    review.interrupt({
                      key: 'one',
                      reason: 'review',
                      message: 'Review',
                    }),
                  ],
                }
              },
            }),
          ],
          messages: [{ role: 'user', content: 'Start' }],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(calls).toHaveLength(0)
      expect(chunks.map((chunk) => chunk.type)).toEqual([
        EventType.RUN_STARTED,
        EventType.MESSAGES_SNAPSHOT,
        EventType.RUN_FINISHED,
      ])
      expect(expectSingleRunFinished(chunks).outcome?.type).toBe('interrupt')
    })

    it('pauses before tools without executing them', async () => {
      const decision = defineInterrupt({
        id: 'before-tools',
        responseSchema: z.object({ proceed: z.boolean() }),
      })
      const execute = vi.fn(() => ({ ok: true }))
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.toolStart('tool-1', 'write'),
            ev.toolArgs('tool-1', '{}'),
            ev.toolEnd('tool-1', 'write', { input: {} }),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          interrupts: [decision],
          middleware: [
            defineChatMiddleware({
              onInterruptBoundary(ctx) {
                if (ctx.phase !== 'beforeTools') return
                return {
                  interrupts: [
                    decision.interrupt({
                      key: 'tools',
                      reason: 'review',
                      message: 'Run tools?',
                    }),
                  ],
                }
              },
            }),
          ],
          messages: [{ role: 'user', content: 'Write it' }],
          tools: [serverTool('write', execute)],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(execute).not.toHaveBeenCalled()
      expect(expectSingleRunFinished(chunks).outcome).toMatchObject({
        type: 'interrupt',
      })
    })

    it('holds later sequential client tools at a beforeTools interrupt', async () => {
      const review = defineInterrupt({
        id: 'before-tools-sequential',
        responseSchema: z.object({ proceed: z.boolean() }),
      })
      const middleware = defineChatMiddleware({
        onInterruptBoundary(ctx) {
          if (ctx.parentRunId || ctx.phase !== 'beforeTools') return
          return {
            interrupts: [
              review.interrupt({
                key: 'tools',
                reason: 'review',
                message: 'Run tools?',
              }),
            ],
          }
        },
        onInterruptResolution() {
          return { toolResume: 'continue' }
        },
      })
      const tools = [clientTool('firstClient'), clientTool('secondClient')]
      const history = [
        { role: 'user' as const, content: 'Run both' },
        {
          role: 'assistant' as const,
          content: '',
          toolCalls: [
            {
              id: 'call_a',
              type: 'function' as const,
              function: { name: 'firstClient', arguments: '{}' },
            },
            {
              id: 'call_b',
              type: 'function' as const,
              function: { name: 'secondClient', arguments: '{}' },
            },
          ],
        },
      ]

      const firstAdapter = createMockAdapter({ iterations: [] })
      const firstChunks = await collectChunks(
        chat({
          adapter: firstAdapter.adapter,
          messages: history,
          tools,
          interrupts: [review],
          middleware: [middleware],
          threadId: 'thread-1',
          runId: 'run-1',
          toolExecution: 'sequential',
        }) as AsyncIterable<StreamChunk>,
      )
      const firstOutcome = expectSingleRunFinished(firstChunks).outcome
      expect(firstOutcome?.type).toBe('interrupt')
      if (firstOutcome?.type !== 'interrupt') {
        throw new Error('Expected a beforeTools interrupt')
      }
      expect(firstOutcome.interrupts.map((interrupt) => interrupt.id)).toEqual([
        'client_tool_call_a',
        expect.stringMatching(/^interrupt-/),
      ])
      const generic = firstOutcome.interrupts.find(
        (interrupt) => interrupt.reason === 'review',
      )
      if (!generic) {
        throw new Error('Expected generic interrupt descriptor')
      }
      const continuation = genericInterruptContinuationFromDescriptor(generic)
      if (!continuation) {
        throw new Error('Expected generic continuation metadata')
      }

      const secondAdapter = createMockAdapter({ iterations: [] })
      const secondChunks = await collectChunks(
        chat({
          adapter: secondAdapter.adapter,
          messages: history,
          tools,
          interrupts: [review],
          middleware: [middleware],
          threadId: 'thread-1',
          runId: 'run-2',
          parentRunId: 'run-1',
          toolExecution: 'sequential',
          resume: [
            {
              interruptId: 'client_tool_call_a',
              status: 'resolved',
              payload: { result: 'a' },
            },
            {
              interruptId: generic.id,
              status: 'resolved',
              payload: { proceed: true },
              metadata: wrapGenericInterruptContinuation(continuation),
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      expect(
        secondChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(secondAdapter.calls).toHaveLength(0)
      expect(expectSingleRunFinished(secondChunks)).toMatchObject({
        outcome: {
          type: 'interrupt',
          interrupts: [
            {
              id: 'client_tool_call_b',
              reason: 'tanstack:client_tool_execution',
              toolCallId: 'call_b',
            },
          ],
        },
      })

      const thirdAdapter = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Done'), ev.runFinished('stop')],
        ],
      })
      const thirdChunks = await collectChunks(
        chat({
          adapter: thirdAdapter.adapter,
          messages: [
            ...history,
            {
              role: 'tool' as const,
              toolCallId: 'call_a',
              content: JSON.stringify({ result: 'a' }),
            },
          ],
          tools,
          interrupts: [review],
          middleware: [middleware],
          threadId: 'thread-1',
          runId: 'run-3',
          parentRunId: 'run-2',
          toolExecution: 'sequential',
          resume: [
            {
              interruptId: 'client_tool_call_b',
              status: 'resolved',
              payload: { result: 'b' },
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      expect(
        thirdChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(thirdAdapter.calls).toHaveLength(1)
      expect(expectSingleRunFinished(thirdChunks).outcome?.type).not.toBe(
        'interrupt',
      )
    })

    it('cancels every pending sequential server tool at a beforeTools interrupt', async () => {
      const review = defineInterrupt({
        id: 'before-tools-sequential-cancel',
        responseSchema: z.object({ proceed: z.boolean() }),
      })
      const ran: Array<string> = []
      const first = serverTool('first', () => {
        ran.push('first')
        return 'ok'
      })
      const second = serverTool('second', () => {
        ran.push('second')
        return 'ok'
      })
      const middleware = defineChatMiddleware({
        onInterruptBoundary(ctx) {
          if (ctx.parentRunId || ctx.phase !== 'beforeTools') return
          return {
            interrupts: [
              review.interrupt({
                key: 'tools',
                reason: 'review',
                message: 'Run tools?',
              }),
            ],
          }
        },
        onInterruptResolution() {
          return { toolResume: 'cancel' }
        },
      })
      const history = [
        { role: 'user' as const, content: 'Run both' },
        {
          role: 'assistant' as const,
          content: '',
          toolCalls: [
            {
              id: 'call_a',
              type: 'function' as const,
              function: { name: 'first', arguments: '{}' },
            },
            {
              id: 'call_b',
              type: 'function' as const,
              function: { name: 'second', arguments: '{}' },
            },
          ],
        },
      ]

      const firstAdapter = createMockAdapter({ iterations: [] })
      const firstChunks = await collectChunks(
        chat({
          adapter: firstAdapter.adapter,
          messages: history,
          tools: [first, second],
          interrupts: [review],
          middleware: [middleware],
          threadId: 'thread-1',
          runId: 'run-1',
          toolExecution: 'sequential',
        }) as AsyncIterable<StreamChunk>,
      )
      expect(ran).toEqual([])
      const firstOutcome = expectSingleRunFinished(firstChunks).outcome
      expect(firstOutcome?.type).toBe('interrupt')
      if (firstOutcome?.type !== 'interrupt') {
        throw new Error('Expected a beforeTools interrupt')
      }
      const generic = firstOutcome.interrupts.find(
        (interrupt) => interrupt.reason === 'review',
      )
      if (!generic) {
        throw new Error('Expected generic interrupt descriptor')
      }
      const continuation = genericInterruptContinuationFromDescriptor(generic)
      if (!continuation) {
        throw new Error('Expected generic continuation metadata')
      }

      const secondAdapter = createMockAdapter({
        iterations: [
          [ev.runStarted(), ev.textContent('Done'), ev.runFinished('stop')],
        ],
      })
      const secondChunks = await collectChunks(
        chat({
          adapter: secondAdapter.adapter,
          messages: history,
          tools: [first, second],
          interrupts: [review],
          middleware: [middleware],
          threadId: 'thread-1',
          runId: 'run-2',
          parentRunId: 'run-1',
          toolExecution: 'sequential',
          resume: [
            {
              interruptId: generic.id,
              status: 'resolved',
              payload: { proceed: false },
              metadata: wrapGenericInterruptContinuation(continuation),
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )
      expect(
        secondChunks.some((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toBe(false)
      expect(ran).toEqual([])
      expect(secondAdapter.calls).toHaveLength(1)
      expect(secondChunks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: 'call_a',
            metadata: {
              tanstack: {
                state: 'output-error',
                toolResultOutcome: 'cancelled',
              },
            },
          }),
          expect.objectContaining({
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: 'call_b',
            metadata: {
              tanstack: {
                state: 'output-error',
                toolResultOutcome: 'cancelled',
              },
            },
          }),
        ]),
      )
      expect(expectSingleRunFinished(secondChunks).outcome?.type).not.toBe(
        'interrupt',
      )
    })

    it('stops after afterTools when resolution returns toolResume stop', async () => {
      const review = defineInterrupt({
        id: 'after-tools-stop',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const execute = vi.fn(() => ({ ok: true }))
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('tool-1', 'write'),
            ev.toolArgs('tool-1', '{}'),
            ev.toolEnd('tool-1', 'write', { input: {} }),
            ev.runFinished('tool_calls'),
          ],
        ],
      })
      const middleware = defineChatMiddleware({
        onInterruptBoundary(ctx) {
          if (ctx.phase !== 'afterTools') return
          return {
            interrupts: [
              review.interrupt({
                key: 'after-tools',
                reason: 'review',
                message: 'Review the tool result',
              }),
            ],
          }
        },
        onInterruptResolution(_ctx, resolutions) {
          for (const resolution of resolutions.for(review)) {
            if (
              resolution.status === 'resolved' &&
              !resolution.response.approved
            ) {
              return { toolResume: 'stop' }
            }
          }
          return { toolResume: 'continue' }
        },
      })

      const first = await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [middleware],
          messages: [{ role: 'user', content: 'Write it' }],
          tools: [serverTool('write', execute)],
          threadId: 'thread-after-tools',
          runId: 'run-after-tools',
        }) as AsyncIterable<StreamChunk>,
      )
      const interrupt = expectSingleRunFinished(first).outcome
      if (interrupt?.type !== 'interrupt') {
        throw new Error('Expected afterTools interrupt')
      }
      const paused = interrupt.interrupts[0]
      if (!paused) throw new Error('Expected interrupt id')
      const continuation = genericInterruptContinuationFromDescriptor(paused)
      if (!continuation) {
        throw new Error('Expected generic continuation metadata')
      }

      const resume = await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [middleware],
          messages: [
            { role: 'user', content: 'Write it' },
            {
              role: 'assistant',
              content: null,
              toolCalls: [
                {
                  id: 'tool-1',
                  type: 'function',
                  function: { name: 'write', arguments: '{}' },
                },
              ],
            },
            { role: 'tool', content: '{"ok":true}', toolCallId: 'tool-1' },
          ],
          tools: [serverTool('write', execute)],
          threadId: 'thread-after-tools',
          runId: 'run-after-tools-resume',
          parentRunId: 'run-after-tools',
          resume: [
            {
              interruptId: paused.id,
              status: 'resolved',
              payload: { approved: false },
              metadata: wrapGenericInterruptContinuation(continuation),
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(execute).toHaveBeenCalledTimes(1)
      expect(calls).toHaveLength(1)
      const terminal = expectSingleRunFinished(resume)
      expect(terminal.outcome).toEqual({ type: 'success' })
      expect(tanstackMetadata(terminal)?.finishReason).toBe('stop')
    })

    it('runs onFinish when resolution returns toolResume stop', async () => {
      const review = defineInterrupt({
        id: 'after-tools-stop-finish',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const onFinish = vi.fn()
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('tool-1', 'write'),
            ev.toolArgs('tool-1', '{}'),
            ev.toolEnd('tool-1', 'write', { input: {} }),
            ev.runFinished('tool_calls'),
          ],
        ],
      })
      const reviewMiddleware = defineChatMiddleware({
        onInterruptBoundary(ctx) {
          if (ctx.phase !== 'afterTools') return
          return {
            interrupts: [
              review.interrupt({
                key: 'after-tools',
                reason: 'review',
                message: 'Review the tool result',
              }),
            ],
          }
        },
        onInterruptResolution() {
          return { toolResume: 'stop' }
        },
      })
      const first = await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [reviewMiddleware],
          messages: [{ role: 'user', content: 'Write it' }],
          tools: [serverTool('write', () => ({ ok: true }))],
          threadId: 'thread-stop-finish',
          runId: 'run-stop-finish',
        }) as AsyncIterable<StreamChunk>,
      )
      const paused = expectSingleRunFinished(first).outcome
      if (paused?.type !== 'interrupt') {
        throw new Error('Expected afterTools interrupt')
      }
      const interrupt = paused.interrupts[0]
      if (!interrupt) throw new Error('Expected interrupt id')
      const continuation = genericInterruptContinuationFromDescriptor(interrupt)
      if (!continuation) {
        throw new Error('Expected generic continuation metadata')
      }

      await collectChunks(
        chat({
          adapter,
          interrupts: [review],
          middleware: [
            reviewMiddleware,
            defineChatMiddleware({ name: 'observe-finish', onFinish }),
          ],
          messages: [
            { role: 'user', content: 'Write it' },
            {
              role: 'assistant',
              content: null,
              toolCalls: [
                {
                  id: 'tool-1',
                  type: 'function',
                  function: { name: 'write', arguments: '{}' },
                },
              ],
            },
            { role: 'tool', content: '{"ok":true}', toolCallId: 'tool-1' },
          ],
          tools: [serverTool('write', () => ({ ok: true }))],
          threadId: 'thread-stop-finish',
          runId: 'run-stop-finish-resume',
          parentRunId: 'run-stop-finish',
          resume: [
            {
              interruptId: interrupt.id,
              status: 'resolved',
              payload: { approved: false },
              metadata: wrapGenericInterruptContinuation(continuation),
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      expect(onFinish).toHaveBeenCalledOnce()
      expect(onFinish.mock.calls[0]?.[1]).toMatchObject({
        finishReason: 'stop',
      })
    })

    it('keeps pending tool calls in the afterModel snapshot', async () => {
      const review = defineInterrupt({
        id: 'after-model-tools',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('tool-1', 'write'),
            ev.toolArgs('tool-1', '{}'),
            ev.toolEnd('tool-1', 'write', { input: {} }),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          interrupts: [review],
          middleware: [
            defineChatMiddleware({
              onInterruptBoundary(ctx) {
                if (ctx.phase !== 'afterModel') return
                return {
                  interrupts: [
                    review.interrupt({
                      key: 'after-model',
                      reason: 'review',
                      message: 'Review before tools',
                    }),
                  ],
                }
              },
            }),
          ],
          messages: [{ role: 'user', content: 'Write it' }],
          tools: [serverTool('write', () => ({ ok: true }))],
        }) as AsyncIterable<StreamChunk>,
      )

      const snapshot = chunks.find(
        (chunk) => chunk.type === EventType.MESSAGES_SNAPSHOT,
      )
      if (!snapshot || snapshot.type !== EventType.MESSAGES_SNAPSHOT) {
        throw new Error('Expected messages snapshot')
      }
      const assistant = snapshot.messages.at(-1)
      expect(assistant).toMatchObject({
        role: 'assistant',
        toolCalls: [
          {
            id: 'tool-1',
            function: { name: 'write' },
          },
        ],
      })
    })

    it.each([
      ['with text', 'Plan'],
      ['thinking only', ''],
    ])(
      'keeps thinking in the afterModel snapshot of a turn without tool calls (%s)',
      async (_label, text) => {
        const review = defineInterrupt({
          id: 'after-model-thinking',
          responseSchema: z.object({ approved: z.boolean() }),
        })
        const middleware = defineChatMiddleware({
          onInterruptBoundary(ctx) {
            if (ctx.phase !== 'afterModel') return
            return {
              interrupts: [
                review.interrupt({
                  key: 'after-model',
                  reason: 'review',
                  message: 'Review the answer',
                }),
              ],
            }
          },
        })
        const { adapter, calls } = createMockAdapter({
          iterations: [
            [
              ev.runStarted(),
              {
                type: EventType.REASONING_MESSAGE_START,
                messageId: 'step-signed',
                role: 'reasoning',
                timestamp: Date.now(),
              },
              {
                type: EventType.REASONING_MESSAGE_CONTENT,
                messageId: 'step-signed',
                delta: 'I think.',
                timestamp: Date.now(),
              },
              {
                type: EventType.REASONING_ENCRYPTED_VALUE,
                subtype: 'message',
                entityId: 'step-signed',
                encryptedValue: 'sig-1',
                timestamp: Date.now(),
              },
              {
                type: EventType.REASONING_MESSAGE_START,
                messageId: 'redacted_thinking-1',
                role: 'reasoning',
                timestamp: Date.now(),
              },
              {
                type: EventType.REASONING_ENCRYPTED_VALUE,
                subtype: 'message',
                entityId: 'redacted_thinking-1',
                encryptedValue: 'opaque-1',
                timestamp: Date.now(),
              },
              ...(text
                ? [ev.textStart(), ev.textContent(text), ev.textEnd()]
                : []),
              ev.runFinished('stop'),
            ],
            [
              ev.runStarted(),
              ev.textStart('msg-2'),
              ev.textContent('Done', 'msg-2'),
              ev.textEnd('msg-2'),
              ev.runFinished('stop'),
            ],
          ],
        })

        const chunks = await collectChunks(
          chat({
            adapter,
            interrupts: [review],
            middleware: [middleware],
            messages: [{ role: 'user', content: 'Plan it' }],
            threadId: 'thread-thinking',
            runId: 'run-thinking',
          }) as AsyncIterable<StreamChunk>,
        )

        const snapshot = chunks.find(
          (chunk) => chunk.type === EventType.MESSAGES_SNAPSHOT,
        )
        if (!snapshot || snapshot.type !== EventType.MESSAGES_SNAPSHOT) {
          throw new Error('Expected messages snapshot')
        }
        const reasoning = snapshot.messages.filter(
          (message) => message.role === 'reasoning',
        )
        expect(reasoning.map((message) => message.encryptedValue)).toEqual([
          'sig-1',
          'opaque-1',
        ])
        expect(reasoning[1]?.id).toMatch(/^redacted_thinking-/)
        expect(snapshot.messages.map((message) => message.role)).toEqual([
          'user',
          'reasoning',
          'reasoning',
          'assistant',
        ])
        if (text) {
          expect(snapshot.messages.at(-1)).toMatchObject({
            role: 'assistant',
            content: text,
          })
        }

        // The client loads the snapshot and sends it back when it resumes.
        const processor = new StreamProcessor()
        for (const chunk of chunks) processor.processChunk(chunk)
        processor.finalizeStream()
        const paused = expectSingleRunFinished(chunks).outcome
        if (paused?.type !== 'interrupt' || !paused.interrupts[0]) {
          throw new Error('Expected afterModel interrupt')
        }
        const continuation = genericInterruptContinuationFromDescriptor(
          paused.interrupts[0],
        )
        if (!continuation) throw new Error('Expected continuation metadata')
        await collectChunks(
          chat({
            adapter,
            interrupts: [review],
            middleware: [middleware],
            messages: processor.getMessages(),
            threadId: 'thread-thinking',
            runId: 'run-thinking-resume',
            parentRunId: 'run-thinking',
            resume: [
              {
                interruptId: paused.interrupts[0].id,
                status: 'resolved',
                payload: { approved: true },
                metadata: wrapGenericInterruptContinuation(continuation),
              },
            ],
          }) as AsyncIterable<StreamChunk>,
        )

        const replayed: Array<ModelMessage> = calls[1]?.messages ?? []
        const assistants = replayed.filter(
          (message) => message.role === 'assistant',
        )
        expect(assistants).toHaveLength(1)
        expect(assistants[0]?.thinking?.map((part) => part.signature)).toEqual([
          'sig-1',
          'opaque-1',
        ])
      },
    )

    it('keeps tool approvals in the afterTools generic batch', async () => {
      const review = defineInterrupt({
        id: 'after-tools-with-approval',
        responseSchema: z.object({ approved: z.boolean() }),
      })
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.toolStart('tool-1', 'delete'),
            ev.toolArgs('tool-1', '{}'),
            ev.toolEnd('tool-1', 'delete', { input: {} }),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          interrupts: [review],
          middleware: [
            defineChatMiddleware({
              onInterruptBoundary(ctx) {
                if (ctx.phase !== 'afterTools') return
                return {
                  interrupts: [
                    review.interrupt({
                      key: 'after-tools',
                      reason: 'review',
                      message: 'Review after tools',
                    }),
                  ],
                }
              },
            }),
          ],
          messages: [{ role: 'user', content: 'Delete it' }],
          tools: [
            {
              ...serverTool('delete', () => ({ ok: true })),
              needsApproval: true,
            },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      const terminal = expectSingleRunFinished(chunks)
      expect(terminal.outcome?.type).toBe('interrupt')
      if (terminal.outcome?.type !== 'interrupt') return
      const reasons = terminal.outcome.interrupts.map(
        (interrupt) => interrupt.reason,
      )
      expect(reasons).toContain('tool_call')
      expect(reasons).toContain('review')
    })

    it('rejects duplicate interrupt definition ids before adapter work', () => {
      const first = defineInterrupt({
        id: 'duplicate-chat-id',
        responseSchema: z.object({ ok: z.boolean() }),
      })
      const second = defineInterrupt({
        id: 'duplicate-chat-id',
        responseSchema: z.object({ ok: z.boolean() }),
      })
      const { adapter } = createMockAdapter({ iterations: [] })

      expect(() =>
        Reflect.apply(chat, undefined, [
          {
            adapter,
            threadId: 'thread-1',
            interrupts: [first, second],
            messages: [{ role: 'user', content: 'Hello' }],
          },
        ]),
      ).toThrow('Duplicate interrupt definition id: duplicate-chat-id')
    })
  })

  describe('AG-UI activity sidecar', () => {
    it('peels inbound activity before adapter messages', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [[ev.runStarted(), ev.textContent('ok'), ev.runFinished()]],
      })

      await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [
            { role: 'user', content: 'hi' },
            {
              id: 'act-1',
              role: 'activity',
              parts: [
                {
                  type: 'activity',
                  activityType: 'SEARCH',
                  content: { q: 'x' },
                },
              ],
            },
            { role: 'assistant', content: 'prior' },
          ],
        }) as AsyncIterable<StreamChunk>,
      )

      const adapterMessages = calls[0]!.messages as Array<{ role: string }>
      expect(adapterMessages.map((message) => message.role)).toEqual([
        'user',
        'assistant',
      ])
    })

    it('emits patched activity on interrupt MESSAGES_SNAPSHOT', async () => {
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.activitySnapshot('act-1', 'SEARCH', { q: 'x' }),
            ev.activityDelta('act-1', 'SEARCH', [
              { op: 'add', path: '/done', value: true },
            ]),
            ev.textStart('stream-assistant'),
            {
              ...ev.toolStart('call_1', 'clientSearch'),
              parentMessageId: 'stream-assistant',
            },
            ev.toolArgs('call_1', '{"query":"test"}'),
            ev.runFinished('tool_calls'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ id: 'user-1', role: 'user', content: 'Search' }],
          tools: [clientTool('clientSearch')],
        }) as AsyncIterable<StreamChunk>,
      )

      const snapshot = chunks.find(
        (value) => value.type === EventType.MESSAGES_SNAPSHOT,
      )
      expect(snapshot).toMatchObject({
        messages: [
          { id: 'user-1', role: 'user', content: 'Search' },
          {
            id: 'act-1',
            role: 'activity',
            activityType: 'SEARCH',
            content: { q: 'x', done: true },
          },
          { id: 'stream-assistant', role: 'assistant' },
        ],
      })
      const adapterMessages = calls[0]!.messages as Array<{ role: string }>
      expect(
        adapterMessages.every((message) => message.role !== 'activity'),
      ).toBe(true)
    })
  })
})

describe('chat() threadId', () => {
  it.each([undefined, ''])('throws when threadId is %j', (threadId) => {
    const { adapter } = createMockAdapter({ iterations: [] })
    expect(() =>
      chat({
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        threadId: threadId as unknown as string,
      }),
    ).toThrow('chat() needs a threadId')
  })
})

describe('chat() wrapFetch', () => {
  it('forwards wrapFetch to adapter.chatStream when no middlewares define onConfig', async () => {
    const { adapter } = createMockAdapter({
      iterations: [
        [
          {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'm1',
            timestamp: Date.now(),
            delta: 'ok',
          },
        ],
      ],
    })
    const chatStreamSpy = vi.spyOn(adapter, 'chatStream')
    const wrapFetch = (next: typeof fetch) => next

    for await (const _chunk of chat({
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      threadId: 'thread-wrap-fetch',
      wrapFetch,
    })) {
      // drain
    }

    expect(chatStreamSpy).toHaveBeenCalledTimes(1)
    expect(chatStreamSpy.mock.calls[0]?.[0]?.wrapFetch).toBe(wrapFetch)
  })
})
