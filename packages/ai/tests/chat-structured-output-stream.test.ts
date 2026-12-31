/**
 * Unit tests for `chat({ outputSchema, stream: true })`'s orchestrator
 * (runStreamingStructuredOutput / runStreamingStructuredOutputImpl in
 * `activities/chat/index.ts`).
 *
 * The orchestrator wraps the adapter's `structuredOutputStream` (or falls back
 * to wrapping the non-streaming `structuredOutput`) and threads Standard-Schema
 * validation through the terminal `CUSTOM structured-output.complete` event.
 * These tests pin the behavior so a future refactor of the orchestrator can't
 * silently regress validation, reasoning forwarding, or the fallback path.
 *
 * Adapter-side branches (chat-completions vs. responses, provider quirks) are
 * exercised by the per-adapter test suites under packages/openai-base
 * and the e2e suite. This file is the orchestrator-only fixture.
 */

import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chat } from '../src/activities/chat/index'
import { modelMessagesToUIMessages } from '../src/activities/chat/messages'
import { fakeText } from '../src/testing'
import { EventType } from '../src/types'
import { tanstackMetadata } from '../src/utilities/merge-metadata'
import { collectChunks, serverTool } from './test-utils'
import type { ModelMessage, StreamChunk, TokenUsage } from '../src/types'
import type { AdapterYieldChunk } from '../src/utilities/adapter-yield-chunk'
import type { AnyTextAdapter } from '../src/activities/chat/adapter'

const PersonSchema = z.object({
  name: z.string(),
  age: z.number(),
  email: z.string().email(),
})
type Person = z.infer<typeof PersonSchema>

const validPerson: Person = {
  name: 'John Doe',
  age: 30,
  email: 'john@example.com',
}

/**
 * Minimal AnyTextAdapter shell — only the fields the orchestrator touches in
 * the no-tools structured-output streaming path. Optional callbacks let each
 * test wire just the behaviour it needs.
 */
function makeAdapter(opts: {
  structuredOutputStream?: (o: unknown) => AsyncIterable<StreamChunk>
  structuredOutput?: (
    o: unknown,
  ) => Promise<{ data: unknown; rawText: string; usage?: TokenUsage }>
}): AnyTextAdapter {
  return {
    kind: 'text' as const,
    name: 'mock',
    model: 'test-model' as const,
    '~types': {
      providerOptions: {} as Record<string, unknown>,
      inputModalities: ['text'] as readonly ['text'],
      messageMetadataByModality: {
        text: undefined as unknown,
        image: undefined as unknown,
        audio: undefined as unknown,
        video: undefined as unknown,
        document: undefined as unknown,
      },
      toolCapabilities: [] as ReadonlyArray<string>,
      toolCallMetadata: undefined as unknown,
      systemPromptMetadata: undefined as never,
    },
    chatStream: () => (async function* () {})(),
    structuredOutput:
      (opts.structuredOutput as AnyTextAdapter['structuredOutput']) ??
      (async () => ({
        data: validPerson,
        rawText: JSON.stringify(validPerson),
      })),
    ...(opts.structuredOutputStream
      ? {
          structuredOutputStream:
            opts.structuredOutputStream as AnyTextAdapter['structuredOutputStream'],
        }
      : {}),
  } as AnyTextAdapter
}

/** Build a complete adapter-emitted structured-output stream. */
function structuredStreamChunks(
  fullJson: string,
  object: unknown,
  reasoning?: string,
): Array<AdapterYieldChunk> {
  return [
    {
      type: EventType.RUN_STARTED,
      runId: 'run-1',
      threadId: 'thread-1',
      timestamp: Date.now(),
    },
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'msg-1',
      role: 'assistant',
      timestamp: Date.now(),
    },
    {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'msg-1',
      delta: fullJson,
      timestamp: Date.now(),
    },
    {
      type: EventType.TEXT_MESSAGE_END,
      messageId: 'msg-1',
      timestamp: Date.now(),
    },
    {
      type: EventType.CUSTOM,
      name: 'structured-output.complete',
      value: {
        object,
        raw: fullJson,
        ...(reasoning ? { reasoning } : {}),
      },
      timestamp: Date.now(),
    },
    {
      type: EventType.RUN_FINISHED,
      runId: 'run-1',
      threadId: 'thread-1',
      finishReason: 'stop',
      timestamp: Date.now(),
    },
  ]
}

describe('chat({ outputSchema, stream: true })', () => {
  describe('native adapter.structuredOutputStream', () => {
    it('forwards a schema-validated structured-output.complete event', async () => {
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            for (const c of structuredStreamChunks(
              JSON.stringify(validPerson),
              validPerson,
            ))
              yield c
          })(),
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      // `collectChunks` expects `AsyncIterable<StreamChunk>`. The orchestrator
      // returns the narrower `StructuredOutputStream<T>` whose element union
      // includes tagged events that TS doesn't always realise are structural
      // subtypes of `CustomEvent` (and thus of `StreamChunk`) — cast through
      // the wider iterable type for the test boundary.
      const chunks = await collectChunks(stream)

      const complete = chunks.find(
        (c) =>
          c.type === EventType.CUSTOM &&
          (c as { name?: string }).name === 'structured-output.complete',
      )
      expect(complete).toBeDefined()
      const value = (complete as { value: { object: Person } }).value
      expect(value.object).toEqual(validPerson)
    })

    it('starts the run with RUN_STARTED when the provider stream opens with an error', async () => {
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            yield {
              type: EventType.RUN_ERROR,
              message: 'auth failed',
              timestamp: Date.now(),
            } as StreamChunk
          })(),
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'extract' }],
          outputSchema: PersonSchema,
          stream: true,
        }),
      )

      expect(chunks[0]?.type).toBe(EventType.RUN_STARTED)
      expect(chunks.some((c) => c.type === EventType.RUN_ERROR)).toBe(true)
    })

    it('ends with RUN_ERROR, the code, and the raw text when the value fails the schema', async () => {
      const invalidObject = { name: 'X', email: 'not-an-email' }
      const raw = JSON.stringify(invalidObject)
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            for (const c of structuredStreamChunks(raw, invalidObject)) yield c
          })(),
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'extract' }],
          outputSchema: PersonSchema,
          stream: true,
        }),
      )

      const runError = chunks.find((c) => c.type === EventType.RUN_ERROR)
      expect(runError).toMatchObject({
        code: 'structured-output-validation-failed',
        metadata: { tanstack: { rawText: raw } },
      })
      // A value that fails the check is not sent as complete.
      expect(
        chunks.some(
          (c) =>
            c.type === EventType.CUSTOM &&
            c.name === 'structured-output.complete',
        ),
      ).toBe(false)
    })

    it('keeps the billed usage when the value fails the schema', async () => {
      const invalidObject = { name: 'X', email: 'not-an-email' }
      const raw = JSON.stringify(invalidObject)
      const usage: TokenUsage = {
        promptTokens: 30,
        completionTokens: 12,
        totalTokens: 42,
      }
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            for (const c of structuredStreamChunks(raw, invalidObject)) {
              yield c.type === EventType.RUN_FINISHED ? { ...c, usage } : c
            }
          })(),
      })
      const onUsage = vi.fn()

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'extract' }],
          outputSchema: PersonSchema,
          stream: true,
          middleware: [{ name: 'usage', onUsage }],
        }),
      )

      const runErrors = chunks.filter((c) => c.type === EventType.RUN_ERROR)
      expect(runErrors).toHaveLength(1)
      expect(runErrors[0]!.usage).toEqual(usage)
      expect(chunks.some((c) => c.type === EventType.RUN_FINISHED)).toBe(false)
      expect(onUsage).toHaveBeenCalledTimes(1)
      expect(onUsage.mock.calls[0]![1]).toEqual(usage)
    })

    it('keeps the schema error when the stream throws after the value', async () => {
      const invalidObject = { name: 'X', email: 'not-an-email' }
      const raw = JSON.stringify(invalidObject)
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            for (const c of structuredStreamChunks(raw, invalidObject)) {
              if (c.type === EventType.RUN_FINISHED) {
                throw new Error('socket closed')
              }
              yield c
            }
          })(),
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'extract' }],
          outputSchema: PersonSchema,
          stream: true,
        }),
      )

      const runErrors = chunks.filter((c) => c.type === EventType.RUN_ERROR)
      expect(runErrors).toHaveLength(1)
      expect(runErrors[0]).toMatchObject({
        code: 'structured-output-validation-failed',
      })
    })

    it('does not check a plain JSON Schema', async () => {
      const invalidObject = { name: 'X' }
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            for (const c of structuredStreamChunks(
              JSON.stringify(invalidObject),
              invalidObject,
            ))
              yield c
          })(),
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'extract' }],
          outputSchema: {
            type: 'object',
            properties: { name: { type: 'string' }, age: { type: 'number' } },
            required: ['name', 'age'],
          },
          stream: true,
        }),
      )

      expect(chunks.some((c) => c.type === EventType.RUN_ERROR)).toBe(false)
    })

    it('forwards `reasoning` through schema validation', async () => {
      const reasoning = 'Reading the prompt… extracting name, age, email… done.'
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            for (const c of structuredStreamChunks(
              JSON.stringify(validPerson),
              validPerson,
              reasoning,
            ))
              yield c
          })(),
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      // `collectChunks` expects `AsyncIterable<StreamChunk>`. The orchestrator
      // returns the narrower `StructuredOutputStream<T>` whose element union
      // includes tagged events that TS doesn't always realise are structural
      // subtypes of `CustomEvent` (and thus of `StreamChunk`) — cast through
      // the wider iterable type for the test boundary.
      const chunks = await collectChunks(stream)

      const complete = chunks.find(
        (c) =>
          c.type === EventType.CUSTOM &&
          (c as { name?: string }).name === 'structured-output.complete',
      ) as
        | {
            value: { object: Person; raw: string; reasoning?: string }
          }
        | undefined

      expect(complete).toBeDefined()
      expect(complete!.value.reasoning).toBe(reasoning)
      expect(complete!.value.object).toEqual(validPerson)
    })

    it('forwards raw JSON text via TEXT_MESSAGE_CONTENT before the terminal event', async () => {
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            for (const c of structuredStreamChunks(
              JSON.stringify(validPerson),
              validPerson,
            ))
              yield c
          })(),
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      // `collectChunks` expects `AsyncIterable<StreamChunk>`. The orchestrator
      // returns the narrower `StructuredOutputStream<T>` whose element union
      // includes tagged events that TS doesn't always realise are structural
      // subtypes of `CustomEvent` (and thus of `StreamChunk`) — cast through
      // the wider iterable type for the test boundary.
      const chunks = await collectChunks(stream)

      const textChunks = chunks.filter(
        (c) => c.type === EventType.TEXT_MESSAGE_CONTENT,
      )
      expect(textChunks.length).toBeGreaterThan(0)
    })
  })

  describe('provider errors', () => {
    it('keeps the provider error body from a native stream as the cause (#1005)', async () => {
      const providerBody = {
        code: 400,
        message: 'Provider returned error',
        metadata: {
          provider_name: 'Alibaba',
          raw: "'messages' must contain the word 'json' in some form",
        },
      }
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            yield {
              type: EventType.RUN_STARTED,
              runId: 'run-1',
              threadId: 'thread-1',
              timestamp: Date.now(),
            }
            yield {
              type: EventType.RUN_ERROR,
              message: 'Provider returned error',
              code: '400',
              rawEvent: providerBody,
              timestamp: Date.now(),
            }
          })(),
      })

      const error = await chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
      }).catch((e: unknown) => e)

      expect(error).toBeInstanceOf(Error)
      expect(error).toMatchObject({
        message: 'Provider returned error',
        code: '400',
        cause: providerBody,
      })
    })
  })

  describe('parse errors', () => {
    it('puts the full raw text on the error from a native stream (#1485)', async () => {
      const one = JSON.stringify({ ...validPerson, name: 'x'.repeat(150) })
      const raw = `${one}\n\n${one}`
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            yield {
              type: EventType.RUN_STARTED,
              runId: 'run-1',
              threadId: 'thread-1',
              timestamp: Date.now(),
            }
            yield {
              type: EventType.TEXT_MESSAGE_START,
              messageId: 'msg-1',
              role: 'assistant',
              timestamp: Date.now(),
            }
            // Two deltas: the full text must be joined, not just the last one.
            yield {
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId: 'msg-1',
              delta: one,
              timestamp: Date.now(),
            }
            yield {
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId: 'msg-1',
              delta: `\n\n${one}`,
              timestamp: Date.now(),
            }
            yield {
              type: EventType.RUN_ERROR,
              message: `Failed to parse structured output as JSON. Content: ${raw.slice(0, 200)}...`,
              code: 'parse-error',
              timestamp: Date.now(),
            }
          })(),
      })

      const error = await chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
      }).catch((e: unknown) => e)

      expect(error).toMatchObject({ code: 'parse-error', rawText: raw })
    })
  })

  describe('fallbackStructuredOutputStream (adapter lacks native streaming)', () => {
    it('synthesizes the AG-UI lifecycle around adapter.structuredOutput', async () => {
      // No `structuredOutputStream` on the adapter — orchestrator falls back
      // to wrapping the non-streaming `structuredOutput` and synthesizing
      // RUN_STARTED → TEXT_MESSAGE_* → structured-output.complete → RUN_FINISHED.
      const adapter = makeAdapter({
        structuredOutput: async () => ({
          data: validPerson,
          rawText: JSON.stringify(validPerson),
        }),
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      // `collectChunks` expects `AsyncIterable<StreamChunk>`. The orchestrator
      // returns the narrower `StructuredOutputStream<T>` whose element union
      // includes tagged events that TS doesn't always realise are structural
      // subtypes of `CustomEvent` (and thus of `StreamChunk`) — cast through
      // the wider iterable type for the test boundary.
      const chunks = await collectChunks(stream)
      const types = chunks.map((c) => c.type)

      // Lifecycle envelope.
      expect(types).toContain(EventType.RUN_STARTED)
      expect(types).toContain(EventType.RUN_FINISHED)
      expect(types).toContain(EventType.TEXT_MESSAGE_START)
      expect(types).toContain(EventType.TEXT_MESSAGE_CONTENT)
      expect(types).toContain(EventType.TEXT_MESSAGE_END)

      // Terminal validated event.
      const complete = chunks.find(
        (c) =>
          c.type === EventType.CUSTOM &&
          (c as { name?: string }).name === 'structured-output.complete',
      ) as { value: { object: Person; raw: string } } | undefined
      expect(complete).toBeDefined()
      expect(complete!.value.object).toEqual(validPerson)
      expect(complete!.value.raw).toBe(JSON.stringify(validPerson))
    })

    it('timestamps fallback completion events after the provider settles', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(1_000)
        const adapter = makeAdapter({
          structuredOutput: async () => {
            vi.setSystemTime(2_000)
            return {
              data: validPerson,
              rawText: JSON.stringify(validPerson),
            }
          },
        })

        const chunks = await collectChunks(
          chat({
            threadId: 'thread-1',
            adapter,
            messages: [{ role: 'user', content: 'extract' }],
            outputSchema: PersonSchema,
            stream: true,
          }),
        )
        const started = chunks.find(
          (chunk) => chunk.type === EventType.RUN_STARTED,
        )
        const start = chunks.find(
          (chunk) =>
            chunk.type === EventType.CUSTOM &&
            chunk.name === 'structured-output.start',
        )
        const complete = chunks.find(
          (chunk) =>
            chunk.type === EventType.CUSTOM &&
            chunk.name === 'structured-output.complete',
        )
        const finished = chunks.find(
          (chunk) => chunk.type === EventType.RUN_FINISHED,
        )

        expect(started?.timestamp).toBe(1_000)
        expect(start?.timestamp).toBe(2_000)
        expect(complete?.timestamp).toBeGreaterThanOrEqual(start!.timestamp!)
        expect(finished?.timestamp).toBeGreaterThanOrEqual(complete!.timestamp!)
      } finally {
        vi.useRealTimers()
      }
    })

    it('checks the fallback value against the schema', async () => {
      const invalidObject = { name: 'X', age: 'not-a-number' }
      const raw = JSON.stringify(invalidObject)
      const adapter = makeAdapter({
        structuredOutput: async () => ({ data: invalidObject, rawText: raw }),
      })

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'extract' }],
          outputSchema: PersonSchema,
          stream: true,
        }),
      )

      expect(chunks.find((c) => c.type === EventType.RUN_ERROR)).toMatchObject({
        code: 'structured-output-validation-failed',
        metadata: { tanstack: { rawText: raw } },
      })
      expect(
        chunks.some(
          (c) =>
            c.type === EventType.CUSTOM &&
            c.name === 'structured-output.complete',
        ),
      ).toBe(false)
    })

    it('forwards adapter-reported usage onto RUN_FINISHED (#758)', async () => {
      // Regression for #758: the fallback wraps the non-streaming
      // `structuredOutput`, whose `{ data, rawText, usage }` result includes
      // token usage. Before the fix the synthesized RUN_FINISHED dropped
      // `usage`, so consumers (and the `runOnUsage` middleware hook) saw
      // `undefined` on every fallback-path provider (Anthropic, Gemini, Ollama).
      const usage: TokenUsage = {
        promptTokens: 125,
        completionTokens: 1346,
        totalTokens: 1471,
        promptTokensDetails: { cachedTokens: 5760 },
      }
      const adapter = makeAdapter({
        structuredOutput: async () => ({
          data: validPerson,
          rawText: JSON.stringify(validPerson),
          usage,
        }),
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      const chunks = await collectChunks(stream)

      const finished = chunks.find((c) => c.type === EventType.RUN_FINISHED)
      expect(finished).toBeDefined()
      expect(finished).not.toHaveProperty('finishReason')
      expect(tanstackMetadata(finished)?.finishReason).toBe('stop')
      expect(finished!.usage).toEqual({
        promptTokens: 125,
        completionTokens: 1346,
        totalTokens: 1471,
        promptTokensDetails: { cachedTokens: 5760 },
      })
    })

    it('puts the usage of a thrown structuredOutput error on RUN_ERROR and onUsage', async () => {
      // The provider bills a call that stops at the token limit or returns
      // bad JSON. The adapter throws with the usage on the error.
      const usage: TokenUsage = {
        promptTokens: 40,
        completionTokens: 512,
        totalTokens: 552,
      }
      const adapter = makeAdapter({
        structuredOutput: async () => {
          throw Object.assign(new Error('response was truncated'), { usage })
        },
      })
      const onUsage = vi.fn()

      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'extract' }],
          outputSchema: PersonSchema,
          stream: true,
          middleware: [{ name: 'usage', onUsage }],
        }),
      )

      const error = chunks.find((c) => c.type === EventType.RUN_ERROR)
      expect(error?.usage).toEqual(usage)
      expect(onUsage).toHaveBeenCalledTimes(1)
      expect(onUsage.mock.calls[0]![1]).toEqual(usage)
    })

    it('omits usage on RUN_FINISHED when the adapter does not report it', async () => {
      // The conditional spread must not synthesize `usage: undefined` for
      // adapters whose `structuredOutput` returns no usage.
      const adapter = makeAdapter({
        structuredOutput: async () => ({
          data: validPerson,
          rawText: JSON.stringify(validPerson),
        }),
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      const chunks = await collectChunks(stream)

      const finished = chunks.find((c) => c.type === EventType.RUN_FINISHED)
      expect(finished).toBeDefined()
      expect('usage' in finished!).toBe(false)
    })
  })

  describe('lifecycle ordering', () => {
    it('starts the run before the agent loop and wraps each model call in a step', async () => {
      const adapter = fakeText()
      adapter.setResponses([
        { text: 'Looking.' },
        { text: JSON.stringify(validPerson) },
      ])
      const chunks = await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'extract' }],
          tools: [serverTool('echo', () => 'ok')],
          outputSchema: PersonSchema,
          stream: true,
        }),
      )

      expect(
        chunks
          .filter(
            (c) =>
              /^(RUN|STEP)_/.test(c.type) || c.type === 'TEXT_MESSAGE_START',
          )
          .map((c) =>
            c.type === EventType.STEP_FINISHED
              ? `${c.type}:${tanstackMetadata(c)?.finishReason}`
              : c.type,
          ),
      ).toEqual([
        'RUN_STARTED',
        'STEP_STARTED',
        'TEXT_MESSAGE_START',
        'STEP_FINISHED:stop',
        'STEP_STARTED',
        'TEXT_MESSAGE_START',
        'STEP_FINISHED:stop',
        'RUN_FINISHED',
      ])
    })

    it('emits structured-output.start before the first TEXT_MESSAGE_CONTENT', async () => {
      // Client-side routing (PR #577) requires `structured-output.start`
      // BEFORE any TEXT_MESSAGE_CONTENT. Without it, JSON deltas would land
      // in a plain TextPart instead of the structured-output part — so
      // `useChat({ outputSchema })` consumers would silently get raw JSON.
      //
      // No adapter currently emits `structured-output.start`, so the
      // engine's finalization step synthesizes one.
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            for (const c of structuredStreamChunks(
              JSON.stringify(validPerson),
              validPerson,
            ))
              yield c
          })(),
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      const chunks = await collectChunks(stream)

      const startIndex = chunks.findIndex(
        (c) =>
          c.type === EventType.CUSTOM &&
          (c as { name?: string }).name === 'structured-output.start',
      )
      const firstContentIndex = chunks.findIndex(
        (c) => c.type === EventType.TEXT_MESSAGE_CONTENT,
      )
      expect(startIndex).toBeGreaterThanOrEqual(0)
      expect(firstContentIndex).toBeGreaterThanOrEqual(0)
      expect(startIndex).toBeLessThan(firstContentIndex)

      // The synthesized start carries a non-empty messageId so the
      // client processor can route deltas to a structured-output part on
      // the correct assistant message.
      const startChunk = chunks[startIndex] as {
        value: { messageId: string }
      }
      expect(typeof startChunk.value.messageId).toBe('string')
      expect(startChunk.value.messageId.length).toBeGreaterThan(0)
    })

    it('synthesizes structured-output.start before forwarding a pre-delta RUN_ERROR', async () => {
      // F1 regression: if the adapter errors before yielding any
      // TEXT_MESSAGE_START (auth failure, network error before stream open,
      // schema-pre-flight throw), the orchestrator must still emit
      // `structured-output.start` so the client snaps an errored
      // structured-output part on a placeholder assistant message. Without
      // this, the UI renders nothing — the part the multi-turn renderer
      // reads off the message never gets created.
      const adapter = makeAdapter({
        // Throws synchronously when fallback awaits it — the adapter never
        // yielded any TEXT_MESSAGE_START.
        structuredOutput: async () => {
          throw new Error('upstream auth failed')
        },
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      const chunks = await collectChunks(stream)

      const startIndex = chunks.findIndex(
        (c) =>
          c.type === EventType.CUSTOM &&
          (c as { name?: string }).name === 'structured-output.start',
      )
      const errorIndex = chunks.findIndex((c) => c.type === EventType.RUN_ERROR)
      expect(startIndex).toBeGreaterThanOrEqual(0)
      expect(errorIndex).toBeGreaterThanOrEqual(0)
      expect(startIndex).toBeLessThan(errorIndex)

      // The synthesized start carries a non-empty messageId so the client
      // processor's `handleCustomEvent` routes it to a placeholder message.
      const startChunk = chunks[startIndex] as {
        value: { messageId: string }
      }
      expect(typeof startChunk.value.messageId).toBe('string')
      expect(startChunk.value.messageId.length).toBeGreaterThan(0)
    })

    it('timestamps fallback errors at the synthesized start boundary', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(1_000)
        const adapter = makeAdapter({
          structuredOutput: async () => {
            vi.setSystemTime(2_000)
            throw new Error('upstream auth failed')
          },
        })

        const chunks = await collectChunks(
          chat({
            threadId: 'thread-1',
            adapter,
            messages: [{ role: 'user', content: 'extract' }],
            outputSchema: PersonSchema,
            stream: true,
          }),
        )
        const started = chunks.find(
          (chunk) => chunk.type === EventType.RUN_STARTED,
        )
        const start = chunks.find(
          (chunk) =>
            chunk.type === EventType.CUSTOM &&
            chunk.name === 'structured-output.start',
        )
        const error = chunks.find((chunk) => chunk.type === EventType.RUN_ERROR)

        expect(started?.timestamp).toBe(1_000)
        expect(start?.timestamp).toBe(2_000)
        expect(error?.timestamp).toBeGreaterThanOrEqual(start!.timestamp!)
      } finally {
        vi.useRealTimers()
      }
    })

    it('forwards adapter-emitted lifecycle ordering (TEXT_MESSAGE_CONTENT precedes structured-output.complete)', async () => {
      // The new streaming orchestrator delegates lifecycle emission to the
      // engine + adapter pipeline. The engine still synthesizes a
      // `structured-output.start` event when the adapter doesn't emit one
      // (see neighboring test "synthesizes structured-output.start ..."),
      // so the consumer always sees a start marker before the first delta.
      // What this test guarantees is the natural delta ordering:
      // TEXT_MESSAGE_CONTENT chunks reach the consumer before the terminal
      // `structured-output.complete` event.
      const adapter = makeAdapter({
        structuredOutputStream: () =>
          (async function* () {
            for (const c of structuredStreamChunks(
              JSON.stringify(validPerson),
              validPerson,
            ))
              yield c
          })(),
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      const chunks = await collectChunks(stream)

      const firstContentIndex = chunks.findIndex(
        (c) => c.type === EventType.TEXT_MESSAGE_CONTENT,
      )
      const completeIndex = chunks.findIndex(
        (c) =>
          c.type === EventType.CUSTOM &&
          (c as { name?: string }).name === 'structured-output.complete',
      )
      expect(firstContentIndex).toBeGreaterThanOrEqual(0)
      expect(completeIndex).toBeGreaterThanOrEqual(0)
      expect(firstContentIndex).toBeLessThan(completeIndex)
    })
  })

  describe('the stored transcript', () => {
    /** Run with a tool, so the agent loop runs before the structured call,
     * and give the part types of each reloaded assistant message. */
    async function reloadedAssistantParts(adapter: AnyTextAdapter) {
      let stored: Array<ModelMessage> = []
      await collectChunks(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'extract' }],
          tools: [serverTool('echo', () => 'ok')],
          outputSchema: PersonSchema,
          stream: true,
          middleware: [
            {
              name: 'capture',
              onFinish(ctx) {
                stored = [...ctx.messages]
              },
            },
          ],
        }),
      )
      return modelMessagesToUIMessages(stored)
        .filter((m) => m.role === 'assistant')
        .map((m) =>
          m.parts.map((p) =>
            p.type === 'thinking' ? `thinking:${p.content}` : p.type,
          ),
        )
    }

    it('keeps thinking with no text and the structured output on one message', async () => {
      // The live chat shows them as one message.
      const adapter = fakeText()
      adapter.setResponses([
        { thinking: 'hmm' },
        { text: JSON.stringify(validPerson) },
      ])

      expect(await reloadedAssistantParts(adapter)).toEqual([
        ['thinking:hmm', 'structured-output'],
      ])
    })

    it('keeps the reasoning of a native structured stream as thinking', async () => {
      // REASONING_MESSAGE_CONTENT is a thinking part of the structured
      // message (docs/structured-outputs/streaming.md).
      const fake = fakeText()
      fake.setResponses([{ text: 'Done.' }])
      const adapter: typeof fake &
        Pick<AnyTextAdapter, 'structuredOutputStream'> = Object.create(fake)
      adapter.structuredOutputStream = async function* () {
        const [started, ...rest] = structuredStreamChunks(
          JSON.stringify(validPerson),
          validPerson,
          'why',
        )
        const at = { messageId: 'r-1', timestamp: Date.now() }
        if (started) yield started
        yield { ...at, type: EventType.REASONING_START }
        yield {
          ...at,
          type: EventType.REASONING_MESSAGE_START,
          role: 'reasoning',
        }
        yield { ...at, type: EventType.REASONING_MESSAGE_CONTENT, delta: 'why' }
        yield { ...at, type: EventType.REASONING_MESSAGE_END }
        yield { ...at, type: EventType.REASONING_END }
        yield* rest
      }

      expect(await reloadedAssistantParts(adapter)).toEqual([
        ['text'],
        ['thinking:why', 'structured-output'],
      ])
    })
  })

  describe('agent-loop short-circuit', () => {
    it('skips chatStream when no tools are configured (no extra provider call before finalization)', async () => {
      let chatStreamCalls = 0
      let structuredStreamCalls = 0
      const adapter: AnyTextAdapter = {
        ...makeAdapter({
          structuredOutputStream: () => {
            structuredStreamCalls++
            return (async function* () {
              for (const c of structuredStreamChunks(
                JSON.stringify(validPerson),
                validPerson,
              ))
                yield c
            })()
          },
        }),
        chatStream: () => {
          chatStreamCalls++
          return (async function* () {})()
        },
      } as AnyTextAdapter

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'extract' }],
        outputSchema: PersonSchema,
        stream: true,
      })

      await collectChunks(stream)

      expect(chatStreamCalls).toBe(0)
      expect(structuredStreamCalls).toBe(1)
    })
  })
})
