import { getEventListeners } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { chat, createInterruptBinding, defineInterrupt } from '@tanstack/ai'
import {
  EventType,
  INTERRUPT_BINDING_VERSION,
  canonicalInterruptJson,
  convertSchemaToJsonSchema,
  digestInterruptJson,
  hashSchemaInput,
  normalizeApprovalSchema,
  toolDefinition,
} from '@tanstack/ai/client'
import { z } from 'zod'
import { InterruptManager } from '../src/interrupt-manager'
import { ChatClient } from '../src/chat-client'
import type {
  AnyTextAdapter,
  InterruptSubmissionError,
  StreamChunk,
} from '@tanstack/ai'
import type {
  AnyClientTool,
  Interrupt,
  InterruptBinding,
  ModelMessage,
} from '@tanstack/ai/client'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { InterruptManagerSubmission } from '../src/interrupt-manager'
import type { ResolvableChatInterrupt, UIMessage } from '../src/types'
import type {
  ConnectConnectionAdapter,
  RunAgentInputContext,
} from '../src/connection-adapters'

const transferDefinition = toolDefinition({
  name: 'transfer',
  description: 'Transfer funds',
  needsApproval: true,
  inputSchema: z.object({ cents: z.number() }),
  outputSchema: z.object({ receipt: z.string() }),
  approvalSchema: {
    approve: z.object({ note: z.string() }),
    reject: z.object({ reason: z.string() }),
  },
})

const lookupDefinition = toolDefinition({
  name: 'lookup',
  description: 'Look up an account',
  outputSchema: z.object({ accountId: z.string() }),
})

const tools = [transferDefinition.client(), lookupDefinition.client()] as const

function descriptor(
  binding: InterruptBinding,
  overrides: Partial<Interrupt> = {},
): Interrupt {
  return {
    id: binding.interruptId,
    reason:
      binding.kind === 'tool-approval'
        ? 'tool_call'
        : binding.kind === 'client-tool-execution'
          ? 'tanstack:client_tool_execution'
          : 'confirmation',
    ...(binding.kind !== 'generic' && { toolCallId: binding.toolCallId }),
    metadata: { 'tanstack:interruptBinding': binding },
    ...overrides,
  }
}

function createManager() {
  const submit = vi.fn(
    async (_submission: InterruptManagerSubmission) => undefined,
  )
  const manager = new InterruptManager({ tools, submit })
  return { manager, submit }
}

function genericDescriptor(id: string): Interrupt {
  return descriptor({
    v: INTERRUPT_BINDING_VERSION,
    kind: 'generic',
    interruptId: id,
    interruptedRunId: 'run-1',
    generation: 1,
    responseSchemaHash: 'none',
  })
}

async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('InterruptManager foreign-interrupt handling', () => {
  it('surfaces an interrupt with no binding as unbound rather than resolvable generic', () => {
    const { manager } = createManager()
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [
        {
          id: 'workflow-approval-1',
          reason: 'approval_requested',
          message: 'Approve the deployment?',
          metadata: { 'acme:workflowApproval': { stepId: 'deploy' } },
        },
      ],
    })

    const [item] = manager.getInterrupts()
    expect(item?.kind).toBe('unbound')
    expect(item?.canResolve).toBe(false)
    // No resume affordance: resolving would submit an answer against a run
    // that has no matching pending descriptor.
    expect(item && 'resolveInterrupt' in item).toBe(false)
    // Still visible, so a UI can show the run is paused.
    expect(item?.message).toBe('Approve the deployment?')
  })

  it('rejects a binding written at an unknown protocol version', () => {
    const { manager } = createManager()
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [
        {
          id: 'future-1',
          reason: 'confirmation',
          metadata: {
            'tanstack:interruptBinding': {
              v: INTERRUPT_BINDING_VERSION + 1,
              kind: 'generic',
              interruptId: 'future-1',
              interruptedRunId: 'run-1',
              generation: 1,
              responseSchemaHash: 'none',
            },
          },
        },
      ],
    })

    const [item] = manager.getInterrupts()
    expect(item?.kind).toBe('unbound')
    expect(item?.canResolve).toBe(false)
  })

  it('keeps a raw generic binding resolvable when run id and schema hash match', () => {
    const responseSchema = {
      type: 'object',
      properties: { confirmed: { type: 'boolean' } },
      required: ['confirmed'],
    }
    const { manager } = createManager()
    manager.hydrate({
      threadId: 'foreign-1',
      interruptedRunId: 'run-foreign-1',
      generation: 0,
      interrupts: [
        {
          id: 'ours',
          reason: 'confirmation',
          message: 'Confirm the shipment?',
          responseSchema,
          metadata: {
            'tanstack:interruptBinding': {
              v: INTERRUPT_BINDING_VERSION,
              kind: 'generic',
              interruptId: 'ours',
              interruptedRunId: 'run-foreign-1',
              generation: 0,
              responseSchemaHash: digestInterruptJson(
                canonicalInterruptJson(responseSchema),
              ),
            },
          },
        },
        {
          id: 'theirs',
          reason: 'approval_requested',
          message: 'Approve the deployment?',
          metadata: { 'acme:workflowApproval': { stepId: 'deploy' } },
        },
      ],
    })

    const [ours, theirs] = manager.getInterrupts()
    expect(ours).toMatchObject({
      kind: 'generic',
      canResolve: true,
      id: 'ours',
    })
    expect(theirs).toMatchObject({
      kind: 'unbound',
      canResolve: false,
      id: 'theirs',
    })
  })

  it('does not let an unbound interrupt block submission of the bound ones', async () => {
    const { manager, submit } = createManager()
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [
        descriptor({
          v: INTERRUPT_BINDING_VERSION,
          kind: 'generic',
          interruptId: 'ours',
          interruptedRunId: 'run-1',
          generation: 1,
          responseSchemaHash: 'none',
        }),
        {
          id: 'theirs',
          reason: 'approval_requested',
          metadata: {},
        },
      ],
    })

    manager.getInterrupts().forEach((item) => {
      if (item.kind === 'generic') item.resolveInterrupt({ ok: true })
    })
    await settle()

    expect(submit).toHaveBeenCalledTimes(1)
    expect(
      submit.mock.calls[0]?.[0].resolutions.map((r) => r.interruptId),
    ).toEqual(['ours'])
  })
})

describe('InterruptManager hydration', () => {
  it('hydrates correlated approval and client-tool bindings into frozen typed snapshots', () => {
    const approval = normalizeApprovalSchema(
      transferDefinition.approvalSchema,
      transferDefinition.inputSchema,
    )
    const approvalBinding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'tool-approval',
      interruptId: 'approval-1',
      interruptedRunId: 'run-1',
      generation: 3,
      toolName: 'transfer',
      toolCallId: 'call-1',
      originalArgs: { cents: 100 },
      inputSchemaHash: hashSchemaInput(transferDefinition.inputSchema),
      approvalSchemaHash: approval.approvalSchemaHash,
      responseSchemaHash: approval.responseSchemaHash,
    }
    const outputSchemaHash = hashSchemaInput(lookupDefinition.outputSchema)
    const clientBinding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'client-tool-execution',
      interruptId: 'client-1',
      interruptedRunId: 'run-1',
      generation: 3,
      toolName: 'lookup',
      toolCallId: 'call-2',
      outputSchemaHash,
      responseSchemaHash: outputSchemaHash,
    }
    const { manager } = createManager()

    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 3,
      interrupts: [
        descriptor(approvalBinding, {
          responseSchema: approval.responseSchema,
        }),
        descriptor(clientBinding),
      ],
    })

    // The client-tool-execution item is hydrated internally but never surfaced
    // publicly â€” only the approval appears in the bound array.
    const snapshot = manager.getInterrupts()
    expect(snapshot.map((item) => item.kind)).toEqual(['tool-approval'])
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot[0])).toBe(true)
    expect(Object.isFrozen(snapshot[0]?.binding)).toBe(true)
  })

  it('hydrates a real core client-tool terminal with distinct schema identity hashes', async () => {
    const coreChunks = [
      {
        type: EventType.RUN_STARTED,
        runId: 'core-run',
        threadId: 'core-thread',
        timestamp: 1,
      },
      {
        type: EventType.TOOL_CALL_START,
        toolCallId: 'core-call',
        toolCallName: lookupDefinition.name,
        timestamp: 1,
      },
      {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'core-call',
        delta: '{}',
        timestamp: 1,
      },
      {
        type: EventType.RUN_FINISHED,
        runId: 'core-run',
        threadId: 'core-thread',
        finishReason: 'tool_calls',
        timestamp: 1,
      },
    ] as Array<StreamChunk>
    const adapter: AnyTextAdapter = {
      kind: 'text',
      name: 'core-interrupt-test',
      model: 'test-model',
      '~types': {
        providerOptions: {},
        inputModalities: ['text'],
        messageMetadataByModality: {
          text: undefined,
          image: undefined,
          audio: undefined,
          video: undefined,
          document: undefined,
        },
        toolCapabilities: [],
        toolCallMetadata: undefined,
        systemPromptMetadata: undefined,
      },
      chatStream: () =>
        (async function* () {
          await Promise.resolve()
          for (const chunk of coreChunks) yield chunk
        })(),
      structuredOutput: () => Promise.resolve({ data: {}, rawText: '{}' }),
    }
    // The ephemeral server path stamps the interrupt binding with
    // interruptedRunId + generation 0 (no persistence gateway involved).
    const emitted: Array<StreamChunk> = []
    for await (const chunk of chat({
      adapter,
      messages: [{ role: 'user', content: 'Look up an account' }],
      tools: [tools[1]],
      runId: 'core-run',
      threadId: 'core-thread',
    })) {
      emitted.push(chunk)
    }
    const terminal = emitted.find(
      (chunk) =>
        chunk.type === EventType.RUN_FINISHED &&
        chunk.outcome?.type === 'interrupt',
    )
    if (
      terminal?.type !== EventType.RUN_FINISHED ||
      terminal.outcome?.type !== 'interrupt'
    ) {
      throw new Error('Expected a real core interrupt terminal.')
    }
    const interrupt = terminal.outcome.interrupts[0]
    if (!interrupt) throw new Error('Expected a client-tool interrupt.')
    const rawBinding = interrupt.metadata?.['tanstack:interruptBinding']
    if (
      rawBinding === null ||
      typeof rawBinding !== 'object' ||
      Array.isArray(rawBinding)
    ) {
      throw new Error('Expected a public interrupt binding.')
    }
    const binding = Object.fromEntries(Object.entries(rawBinding))
    const expectedOutputSchemaHash = hashSchemaInput(
      lookupDefinition.outputSchema,
    )
    const expectedResponseSchema =
      convertSchemaToJsonSchema(lookupDefinition.outputSchema) ?? {}
    const expectedResponseSchemaHash = digestInterruptJson(
      canonicalInterruptJson(expectedResponseSchema),
    )
    expect(binding.outputSchemaHash).toBe(expectedOutputSchemaHash)
    expect(binding.responseSchemaHash).toBe(expectedResponseSchemaHash)
    expect(binding.outputSchemaHash).not.toBe(binding.responseSchemaHash)

    const { manager } = createManager()
    manager.hydrate({
      threadId: 'core-thread',
      interruptedRunId: 'core-run',
      generation: 0,
      interrupts: terminal.outcome.interrupts,
    })
    // A correctly-correlated client-tool item is internal only â€” not public.
    expect(manager.getInterrupts()).toHaveLength(0)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const drifted = {
      threadId: 'core-thread',
      interruptedRunId: 'core-run',
      generation: 0,
      interrupts: [
        {
          ...interrupt,
          metadata: {
            ...interrupt.metadata,
            'tanstack:interruptBinding': {
              ...binding,
              outputSchemaHash: 'sha256:configured-schema-drift',
            },
          },
        },
      ],
    }
    manager.hydrate(drifted)
    manager.hydrate(drifted)
    expect(manager.getInterrupts()[0]?.kind).toBe('generic')
    // Warned once per interrupt, naming the tool.
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0]?.[0]).toContain(
      `for tool "${lookupDefinition.name}": the server and client tool schemas differ`,
    )
    warn.mockRestore()
  })

  it('sends a client tool result through the generic fallback when the schemas differ', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { manager, submit } = createManager()
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [
        descriptor({
          v: INTERRUPT_BINDING_VERSION,
          kind: 'client-tool-execution',
          interruptId: 'client-1',
          interruptedRunId: 'run-1',
          generation: 1,
          toolName: 'lookup',
          toolCallId: 'call-1',
          outputSchemaHash: 'sha256:server-schema',
          responseSchemaHash: 'sha256:server-schema',
        }),
      ],
    })
    expect(manager.getInterrupts()[0]).toMatchObject({
      kind: 'generic',
      canResolve: true,
    })

    expect(
      manager.resolveClientToolOutput('call-1', { accountId: 'acct-1' }),
    ).toBe(true)
    await settle()

    expect(submit).toHaveBeenCalledOnce()
    expect(submit.mock.calls[0]?.[0].resolutions).toMatchObject([
      {
        interruptId: 'client-1',
        status: 'resolved',
        payload: { accountId: 'acct-1' },
      },
    ])
    warn.mockRestore()
  })

  it('gives the 0.x approval and client-tool reasons no special meaning', () => {
    const { manager } = createManager()

    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [
        { id: 'approval-1', reason: 'approval_required', toolCallId: 'call-1' },
        { id: 'client-1', reason: 'client_tool_input', toolCallId: 'call-2' },
      ],
    })

    // Only the binding decides the kind. Without one, both are unbound.
    expect(manager.getInterrupts().map((interrupt) => interrupt.kind)).toEqual([
      'unbound',
      'unbound',
    ])
  })

  it('degrades mismatched tool correlation to generic without trusting wire correlation', () => {
    const outputSchemaHash = hashSchemaInput(lookupDefinition.outputSchema)
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'client-tool-execution',
      interruptId: 'client-1',
      interruptedRunId: 'untrusted-run',
      generation: 99,
      toolName: 'lookup',
      toolCallId: 'expected-call',
      outputSchemaHash,
      responseSchemaHash: outputSchemaHash,
    }
    const { manager } = createManager()

    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 3,
      interrupts: [descriptor(binding, { toolCallId: 'other-call' })],
    })

    expect(manager.getInterrupts()[0]).toMatchObject({
      kind: 'generic',
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 3,
    })
  })

  it('resolves a generic item regardless of its wire response schema', () => {
    const responseSchema = {
      $schema: 'https://json-schema.org/draft/2019-09/schema',
      type: 'object',
    }
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'generic',
      interruptId: 'generic-1',
      interruptedRunId: 'run-1',
      generation: 1,
      responseSchemaHash: digestInterruptJson(
        canonicalInterruptJson(responseSchema),
      ),
    }
    const { manager } = createManager()
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [
        descriptor(binding, {
          // The library does not compile or validate the wire schema, so even a
          // schema in another dialect leaves the item resolvable. The
          // application validates the value itself before resolving.
          responseSchema,
        }),
      ],
    })

    const item = manager.getInterrupts()[0]
    if (item?.kind !== 'generic') throw new Error('Expected generic interrupt')
    expect(item.canResolve).toBe(true)
    item.cancel()
    // Cancellation immediately submits the batch; submitting items are omitted
    // from the public interrupt list (not user-actionable while the resume
    // stream is in flight).
    expect(manager.getInterrupts()).toEqual([])
    expect(manager.getResuming()).toBe(true)
  })

  it('does not treat a generic binding as resumable when the schema hash does not match', () => {
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'generic',
      interruptId: 'generic-1',
      interruptedRunId: 'run-1',
      generation: 1,
      responseSchemaHash: 'other-hash',
    }
    const { manager } = createManager()
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [
        descriptor(binding, {
          responseSchema: { type: 'object' },
        }),
      ],
    })

    const item = manager.getInterrupts()[0]
    expect(item).toMatchObject({ kind: 'generic', canResolve: false })
  })

  it('records a stale error when two first-party items share a batchIndex', () => {
    const review = defineInterrupt({
      id: 'approval',
      responseSchema: z.object({ answer: z.number() }),
    })
    const responseSchema = convertSchemaToJsonSchema(review.responseSchema)
    const hash = digestInterruptJson(canonicalInterruptJson(responseSchema))
    const first: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'generic',
      interruptId: 'generic-1',
      interruptedRunId: 'run-1',
      generation: 1,
      definitionId: 'approval',
      key: 'one',
      batchIndex: 0,
      responseSchemaHash: hash,
    }
    const second: InterruptBinding = {
      ...first,
      interruptId: 'generic-2',
      key: 'two',
    }
    const manager = new InterruptManager({
      tools,
      interrupts: [review],
      submit: vi.fn(async () => undefined),
    })
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [
        descriptor(first, { responseSchema }),
        descriptor(second, { responseSchema }),
      ],
    })

    for (const item of manager.getInterrupts()) {
      expect(item).toMatchObject({
        kind: 'generic',
        canResolve: false,
        status: 'error',
      })
      if (item.kind === 'generic') {
        expect(item.errors[0]?.code).toBe('stale')
      }
    }
  })

  it('hydrates a first-party item from the producer binding and schema hash', () => {
    const review = defineInterrupt({
      id: 'review-plan',
      payloadSchema: z.object({
        title: z.string(),
        boundary: z.enum([
          'beforeModel',
          'afterModel',
          'beforeTools',
          'afterTools',
        ]),
      }),
      responseSchema: z.object({
        approved: z.boolean(),
        note: z.string(),
      }),
    })
    const request = review.interrupt({
      key: 'generic-before-model-review',
      reason: 'review_required',
      message: 'Review the plan at beforeModel',
      payload: {
        title: 'Middleware review plan',
        boundary: 'beforeModel' as const,
      },
    })
    const emission = createInterruptBinding(request, { batchIndex: 0 })
    const interruptId = 'interrupt-1'
    const manager = new InterruptManager({
      tools,
      interrupts: [review],
      submit: vi.fn(async () => undefined),
    })
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 0,
      interrupts: [
        {
          id: interruptId,
          reason: request.reason,
          message: request.message,
          ...(emission.descriptor.responseSchemaCanonicalJson !== undefined
            ? {
                responseSchema: JSON.parse(
                  emission.descriptor.responseSchemaCanonicalJson,
                ),
              }
            : {}),
          metadata: {
            'tanstack:interruptBinding': {
              v: INTERRUPT_BINDING_VERSION,
              kind: 'generic',
              interruptId,
              interruptedRunId: 'run-1',
              generation: 0,
              definitionId: emission.descriptor.definitionId,
              key: emission.descriptor.key,
              batchIndex: emission.descriptor.batchIndex,
              ...(emission.descriptor.payloadSchemaHash !== undefined
                ? { payloadSchemaHash: emission.descriptor.payloadSchemaHash }
                : {}),
              ...(emission.descriptor.responseSchemaHash !== undefined
                ? {
                    responseSchemaHash: emission.descriptor.responseSchemaHash,
                  }
                : {}),
            },
            ...(emission.payload !== undefined
              ? { 'tanstack:interruptPayload': emission.payload }
              : {}),
          },
        },
      ],
    })

    const item = manager.getInterrupts()[0]
    expect(item).toMatchObject({
      kind: 'generic',
      canResolve: true,
      definitionId: 'review-plan',
    })
  })
})

describe('InterruptManager transactions', () => {
  it('waits for a complete multi-item batch and submits a singleton immediately', async () => {
    const multi = createManager()
    multi.manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('one'), genericDescriptor('two')],
    })

    const first = multi.manager.getInterrupts()[0]
    if (first?.kind !== 'generic') throw new Error('Expected generic interrupt')
    first.resolveInterrupt('first')
    expect(multi.submit).not.toHaveBeenCalled()
    expect(multi.manager.getInterrupts()[0]?.status).toBe('staged')
    const second = multi.manager.getInterrupts()[1]
    if (second?.kind !== 'generic')
      throw new Error('Expected generic interrupt')
    second.cancel()
    expect(multi.submit).toHaveBeenCalledTimes(1)

    const single = createManager()
    single.manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('only')],
    })
    const only = single.manager.getInterrupts()[0]
    if (only?.kind !== 'generic') throw new Error('Expected generic interrupt')
    only.resolveInterrupt('done')
    expect(single.submit).toHaveBeenCalledTimes(1)
    await settle()
  })

  it('validates async Standard Schema candidates and preserves a prior valid draft', async () => {
    const asyncOutputSchema: StandardSchemaV1<unknown, { accountId: string }> =
      {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: async (value) =>
            isAccountOutput(value)
              ? { value }
              : { issues: [{ message: 'accountId is required' }] },
        },
      }
    const asyncTool = toolDefinition({
      name: 'asyncLookup',
      description: 'Async validation',
      outputSchema: asyncOutputSchema,
    }).client()
    const outputSchemaHash = hashSchemaInput(asyncOutputSchema)
    const submit = vi.fn(
      async (_submission: InterruptManagerSubmission) => undefined,
    )
    const manager = new InterruptManager({
      tools: [asyncTool] as const,
      submit,
    })
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'client-tool-execution',
      interruptId: 'async-1',
      interruptedRunId: 'run-1',
      generation: 1,
      toolName: 'asyncLookup',
      toolCallId: 'call-1',
      outputSchemaHash,
      responseSchemaHash: outputSchemaHash,
    }
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [descriptor(binding), genericDescriptor('other')],
    })

    // `client-tool-execution` is internal only: the public array surfaces just
    // the generic item, never the client tool.
    expect(manager.getInterrupts()).toHaveLength(1)
    expect(manager.getInterrupts()[0]?.kind).toBe('generic')

    // The client tool result resolves through the internal path (the same one
    // `addToolResult` uses) and is validated against the tool's output schema.
    expect(
      manager.resolveClientToolOutput('call-1', { accountId: 'valid' }),
    ).toBe(true)
    await settle()

    // The batch submits only once both the internal client-tool item and the
    // public generic item are resolved.
    expect(submit).not.toHaveBeenCalled()
    const generic = manager.getInterrupts()[0]
    if (generic?.kind !== 'generic') {
      throw new Error('Expected generic interrupt')
    }
    generic.resolveInterrupt('done')
    await settle()
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('rolls callback transactions back on thrown, returned, thenable, or incomplete work', () => {
    const { manager, submit } = createManager()
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('one'), genericDescriptor('two')],
    })

    manager.resolve(() => {
      throw new Error('transaction failed')
    })
    Reflect.apply(manager.resolve, manager, [
      (item: ResolvableChatInterrupt<typeof tools>) => {
        item.cancel()
        return 'not undefined'
      },
    ])
    Reflect.apply(manager.resolve, manager, [() => Promise.resolve()])
    manager.resolve((item) => {
      if (item.id === 'one') item.cancel()
      return undefined
    })

    expect(submit).not.toHaveBeenCalled()
    expect(
      manager.getInterrupts().every((item) => item.status === 'pending'),
    ).toBe(true)
    expect(manager.getInterruptErrors()).toHaveLength(4)
  })

  it('seals transaction items, invokes the callback once per item, and submits atomically', () => {
    const { manager, submit } = createManager()
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('one'), genericDescriptor('two')],
    })
    const calls: Array<string> = []
    let lateCancel: (() => void) | undefined

    manager.resolve((item) => {
      calls.push(item.id)
      if (item.id === 'one') lateCancel = item.cancel
      item.cancel()
      return undefined
    })

    expect(calls).toEqual(['one', 'two'])
    expect(submit).toHaveBeenCalledTimes(1)
    expect(() => lateCancel?.()).toThrow('inactive')
    // Submitting items are omitted from the public list while the resume
    // stream is in flight.
    expect(manager.getInterrupts()).toEqual([])
    expect(manager.getResuming()).toBe(true)
  })

  it('permits boolean bulk resolution only for payloadless tool approvals and cancels all payloadlessly', () => {
    const approvalTool = toolDefinition({
      name: 'confirmOnly',
      description: 'Confirm only',
      needsApproval: true,
    }).client()
    const approval = normalizeApprovalSchema(undefined, undefined)
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'tool-approval',
      interruptId: 'approval-1',
      interruptedRunId: 'run-1',
      generation: 1,
      toolName: 'confirmOnly',
      toolCallId: 'call-1',
      originalArgs: {},
      inputSchemaHash: hashSchemaInput(undefined),
      approvalSchemaHash: approval.approvalSchemaHash,
      responseSchemaHash: approval.responseSchemaHash,
    }
    const submit = vi.fn(
      async (_submission: InterruptManagerSubmission) => undefined,
    )
    const approvals = new InterruptManager({
      tools: [approvalTool] as const,
      submit,
    })
    approvals.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [
        descriptor(binding, { responseSchema: approval.responseSchema }),
      ],
    })
    approvals.resolve(true)
    expect(submit.mock.calls[0]?.[0].resolutions).toEqual([
      {
        interruptId: 'approval-1',
        status: 'resolved',
        payload: { approved: true },
      },
    ])

    const generic = createManager()
    generic.manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('generic')],
    })
    generic.manager.resolve(false)
    expect(generic.submit).not.toHaveBeenCalled()
    expect(generic.manager.getInterruptErrors()[0]?.code).toBe(
      'unsupported-bulk-operation',
    )
    generic.manager.cancel()
    expect(generic.submit.mock.calls[0]?.[0].resolutions).toEqual([
      { interruptId: 'generic', status: 'cancelled' },
    ])
  })

  it('retries the exact frozen batch only for retryable failures', async () => {
    const retryable = {
      scope: 'batch' as const,
      code: 'transport' as const,
      message: 'offline',
      source: 'transport' as const,
      retryable: true,
      interruptIds: ['generic'],
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
    }
    const submit = vi
      .fn(async (_submission: InterruptManagerSubmission) => undefined)
      .mockRejectedValueOnce({ errors: [retryable] })
      .mockResolvedValue(undefined)
    const manager = new InterruptManager({ submit })
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('generic')],
    })
    const retryItem = manager.getInterrupts()[0]
    if (retryItem?.kind !== 'generic') {
      throw new Error('Expected generic interrupt')
    }
    retryItem.resolveInterrupt('answer')
    await settle()

    const firstSubmission = submit.mock.calls[0]?.[0]
    manager.retry()
    expect(submit.mock.calls[1]?.[0]).toBe(firstSubmission)
    await settle()
    const cleared = manager.getInterrupts()[0]
    if (cleared && cleared.kind !== 'unbound') {
      cleared.clearResolution()
    }
    manager.retry()
    expect(submit).toHaveBeenCalledTimes(2)
  })

  it('ignores a submission failure after reset', async () => {
    let rejectSubmission!: (reason?: unknown) => void
    const submit = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSubmission = reject
        }),
    )
    const manager = new InterruptManager({ submit })
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('generic')],
    })
    const item = manager.getInterrupts()[0]
    if (item?.kind !== 'generic') throw new Error('Expected generic interrupt')
    item.resolveInterrupt('answer')

    manager.reset()
    const resetState = manager.getState()
    rejectSubmission(new Error('offline'))
    await settle()

    expect(manager.getState()).toBe(resetState)
    expect(manager.getInterruptErrors()).toEqual([])
    expect(manager.getResuming()).toBe(false)
  })

  it('does not let a stale submission settle a rehydrated submission', async () => {
    const operations: Array<{
      resolve: () => void
      reject: (reason?: unknown) => void
    }> = []
    const submit = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          operations.push({ resolve, reject })
        }),
    )
    const manager = new InterruptManager({ submit })
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('old')],
    })
    const oldItem = manager.getInterrupts()[0]
    if (oldItem?.kind !== 'generic') {
      throw new Error('Expected generic interrupt')
    }
    oldItem.resolveInterrupt('old answer')

    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-2',
      generation: 2,
      interrupts: [
        descriptor({
          v: INTERRUPT_BINDING_VERSION,
          kind: 'generic',
          interruptId: 'current',
          interruptedRunId: 'run-2',
          generation: 2,
          responseSchemaHash: 'none',
        }),
      ],
    })
    const currentItem = manager.getInterrupts()[0]
    if (currentItem?.kind !== 'generic') {
      throw new Error('Expected generic interrupt')
    }
    currentItem.resolveInterrupt('current answer')

    expect(operations).toHaveLength(2)
    operations[0]!.reject(new Error('old failure'))
    await settle()

    expect(manager.getInterruptErrors()).toEqual([])
    expect(manager.getResuming()).toBe(true)
    expect(manager.getInterrupts()).toEqual([])

    operations[1]!.resolve()
    await settle()
    expect(manager.getResuming()).toBe(false)
  })

  it('does not enable retry for expired/stale/conflict server failures', async () => {
    for (const code of ['expired', 'stale', 'conflict'] as const) {
      const submit = vi.fn(async () => {
        throw {
          errors: [
            {
              scope: 'batch' as const,
              code,
              message: `${code} failure`,
              source: 'server' as const,
              retryable: true, // server may claim retryable; client must not
              interruptIds: ['generic'],
              threadId: 'thread-1',
              interruptedRunId: 'run-1',
              generation: 1,
            },
          ],
        }
      })
      const manager = new InterruptManager({ submit })
      manager.hydrate({
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
        interrupts: [genericDescriptor('generic')],
      })
      const item = manager.getInterrupts()[0]
      if (item?.kind !== 'generic') throw new Error('Expected generic')
      item.resolveInterrupt('answer')
      await settle()
      expect(manager.getInterruptErrors().some((e) => e.code === code)).toBe(
        true,
      )
      manager.retry()
      expect(submit).toHaveBeenCalledTimes(1)
    }
  })

  it('surfaces client-tool validation failures on interruptErrors', async () => {
    const { manager } = createManager()
    const outputSchemaHash = hashSchemaInput(lookupDefinition.outputSchema)
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'client-tool-execution',
      interruptId: 'client-1',
      interruptedRunId: 'run-1',
      generation: 1,
      toolName: 'lookup',
      toolCallId: 'call-1',
      outputSchemaHash,
      responseSchemaHash: outputSchemaHash,
    }
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [descriptor(binding)],
    })
    expect(manager.resolveClientToolOutput('call-1', { wrong: true })).toBe(
      true,
    )
    await settle()
    expect(manager.getInterrupts()).toHaveLength(0)
    expect(
      manager
        .getInterruptErrors()
        .some((error) => error.code === 'item-validation-failed'),
    ).toBe(true)
  })

  it('stages client-tool errors without validating the success schema', async () => {
    const { manager, submit } = createManager()
    const outputSchemaHash = hashSchemaInput(lookupDefinition.outputSchema)
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'client-tool-execution',
      interruptId: 'client-1',
      interruptedRunId: 'run-1',
      generation: 1,
      toolName: 'lookup',
      toolCallId: 'call-1',
      outputSchemaHash,
      responseSchemaHash: outputSchemaHash,
    }
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [descriptor(binding)],
    })

    expect(manager.resolveClientToolError('call-1', 'Lookup failed')).toBe(true)
    await settle()

    expect(submit.mock.calls[0]?.[0].resolutions).toEqual([
      {
        interruptId: 'client-1',
        status: 'resolved',
        payload: { error: 'Lookup failed' },
        metadata: { tanstack: { state: 'output-error' } },
      },
    ])
  })

  it('reports client-tool canonicalization failures as invalid output', async () => {
    const canonicalTool = toolDefinition({
      name: 'canonical',
      description: 'Return canonical output',
    }).client()
    const outputSchemaHash = hashSchemaInput(canonicalTool.outputSchema)
    const submit = vi.fn(
      async (_submission: InterruptManagerSubmission) => undefined,
    )
    const manager = new InterruptManager({ tools: [canonicalTool], submit })
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'client-tool-execution',
      interruptId: 'client-1',
      interruptedRunId: 'run-1',
      generation: 1,
      toolName: 'canonical',
      toolCallId: 'call-1',
      outputSchemaHash,
      responseSchemaHash: outputSchemaHash,
    }
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [descriptor(binding)],
    })

    expect(
      manager.resolveClientToolOutput('call-1', {
        value: undefined,
      }),
    ).toBe(true)
    await settle()

    expect(submit).not.toHaveBeenCalled()
    expect(
      manager
        .getInterruptErrors()
        .some((error) => error.code === 'item-validation-failed'),
    ).toBe(true)
  })

  it('supersedes a server batch error set without dropping local client, transport, or item errors', async () => {
    const firstErrors: ReadonlyArray<InterruptSubmissionError> = [
      {
        scope: 'batch',
        code: 'incomplete-batch',
        message: 'first incomplete batch',
        source: 'client',
        retryable: false,
        interruptIds: ['generic'],
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
      },
      {
        scope: 'batch',
        code: 'item-validation-failed',
        message: 'first aggregate validation failure',
        source: 'client',
        retryable: false,
        interruptIds: ['generic'],
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
      },
      {
        scope: 'item',
        interruptId: 'generic',
        code: 'unknown-interrupt',
        message: 'first item failure',
        source: 'client',
        retryable: false,
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
      },
      {
        scope: 'batch',
        code: 'transport',
        message: 'transport failure remains locally actionable',
        source: 'transport',
        retryable: false,
        interruptIds: ['generic'],
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
      },
    ]
    const secondErrors: ReadonlyArray<InterruptSubmissionError> = [
      {
        scope: 'batch',
        code: 'incomplete-batch',
        message: 'updated incomplete batch',
        source: 'client',
        retryable: false,
        interruptIds: ['generic'],
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
      },
      {
        scope: 'batch',
        code: 'server',
        message: 'a distinct server failure',
        source: 'client',
        retryable: false,
        interruptIds: ['generic'],
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
      },
      {
        scope: 'item',
        interruptId: 'generic',
        code: 'unknown-interrupt',
        message: 'updated item failure',
        source: 'client',
        retryable: false,
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
      },
    ]
    const submit = vi
      .fn(async (_submission: InterruptManagerSubmission) => undefined)
      .mockRejectedValueOnce({ errors: firstErrors })
      .mockRejectedValueOnce({ errors: secondErrors })
    const manager = new InterruptManager({ submit })
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('generic')],
    })

    manager.resolve(() => undefined)
    const firstItem = manager.getInterrupts()[0]
    if (firstItem?.kind !== 'generic') {
      throw new Error('Expected generic interrupt')
    }
    firstItem.resolveInterrupt('first answer')
    await settle()
    const clearedItem = manager.getInterrupts()[0]
    if (clearedItem?.kind !== 'generic') {
      throw new Error('Expected generic interrupt')
    }
    clearedItem.clearResolution()
    const secondItem = manager.getInterrupts()[0]
    if (secondItem?.kind !== 'generic') {
      throw new Error('Expected generic interrupt')
    }
    secondItem.resolveInterrupt('second answer')
    await settle()

    expect(manager.getInterruptErrors()).toMatchObject([
      {
        code: 'incomplete-batch',
        message: 'Interrupt transaction did not resolve every item.',
        source: 'client',
      },
      {
        code: 'transport',
        message: 'transport failure remains locally actionable',
        source: 'transport',
      },
      {
        code: 'incomplete-batch',
        message: 'updated incomplete batch',
        source: 'client',
      },
      {
        code: 'server',
        message: 'a distinct server failure',
        source: 'client',
      },
    ])
    expect(manager.getInterrupts()[0]?.errors).toMatchObject([
      {
        code: 'unknown-interrupt',
        message: 'updated item failure',
        source: 'client',
      },
    ])
  })

  it('rejects submission errors that do not correlate to the active interrupt batch', async () => {
    const foreignErrors: ReadonlyArray<InterruptSubmissionError> = [
      {
        scope: 'item',
        interruptId: 'generic',
        code: 'unknown-interrupt',
        message: 'foreign thread',
        source: 'server',
        retryable: false,
        threadId: 'other-thread',
        interruptedRunId: 'run-1',
        generation: 1,
      },
      {
        scope: 'item',
        interruptId: 'generic',
        code: 'unknown-interrupt',
        message: 'foreign run',
        source: 'server',
        retryable: false,
        threadId: 'thread-1',
        interruptedRunId: 'other-run',
        generation: 1,
      },
      {
        scope: 'item',
        interruptId: 'generic',
        code: 'unknown-interrupt',
        message: 'foreign generation',
        source: 'server',
        retryable: false,
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 2,
      },
      {
        scope: 'item',
        interruptId: 'other-interrupt',
        code: 'unknown-interrupt',
        message: 'foreign item',
        source: 'server',
        retryable: false,
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
      },
      {
        scope: 'batch',
        code: 'item-validation-failed',
        message: 'foreign batch',
        source: 'server',
        retryable: false,
        interruptIds: ['other-interrupt'],
        threadId: 'thread-1',
        interruptedRunId: 'run-1',
        generation: 1,
      },
    ]
    const submit = vi
      .fn(async (_submission: InterruptManagerSubmission) => undefined)
      .mockRejectedValueOnce({ errors: foreignErrors })
    const manager = new InterruptManager({ submit })
    manager.hydrate({
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [genericDescriptor('generic')],
    })
    const item = manager.getInterrupts()[0]
    if (item?.kind !== 'generic') {
      throw new Error('Expected generic interrupt')
    }

    item.resolveInterrupt('answer')
    await settle()

    expect(manager.getInterrupts()[0]?.errors).toEqual([])
    expect(manager.getInterruptErrors()).toMatchObject([
      {
        code: 'protocol',
        message: 'Interrupt submission errors did not match the active batch.',
        source: 'client',
        retryable: false,
      },
    ])
  })
})

function isAccountOutput(value: unknown): value is { accountId: string } {
  return (
    value !== null &&
    typeof value === 'object' &&
    'accountId' in value &&
    typeof value.accountId === 'string' &&
    value.accountId.length > 0
  )
}

describe('ChatClient native interrupts', () => {
  function pendingLookup(
    outputSchemaHash = hashSchemaInput(lookupDefinition.outputSchema),
  ) {
    return descriptor({
      v: INTERRUPT_BINDING_VERSION,
      kind: 'client-tool-execution',
      interruptId: 'client-1',
      interruptedRunId: 'run-1',
      generation: 1,
      toolName: 'lookup',
      toolCallId: 'call-1',
      outputSchemaHash,
      responseSchemaHash: outputSchemaHash,
    })
  }

  it('discards the failed result when the server changes the pending descriptor', async () => {
    const { manager, submit } = createManager()
    const pending = pendingLookup()
    const batch = {
      threadId: 'thread-1',
      interruptedRunId: 'run-1',
      generation: 1,
      interrupts: [pending],
    }
    manager.hydrate(batch)
    submit.mockRejectedValueOnce(new Error('lost resume'))
    manager.resolveClientToolOutput('call-1', { accountId: 'original' })
    await vi.waitFor(() =>
      expect(manager.getInterruptErrors()[0]?.code).toBe('transport'),
    )
    manager.hydrate(
      {
        ...batch,
        interrupts: [{ ...pending, message: 'Updated request' }],
      },
      'hydrate',
    )
    expect(manager.isClientToolPending('call-1')).toBe(true)
    manager.retry()
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['matching', hashSchemaInput(lookupDefinition.outputSchema)],
    ['different', hashSchemaInput(z.object({ accountId: z.string().min(1) }))],
  ] as const)(
    'retries the same client tool result with %s server and client schemas',
    async (_label, outputSchemaHash) => {
      const execute = vi.fn(() => ({ accountId: 'original' }))
      const pending = pendingLookup(outputSchemaHash)
      const hydrate = vi.fn(async () => ({
        messages: [
          {
            id: 'm1',
            role: 'assistant',
            parts: [
              {
                type: 'tool-call',
                id: 'call-1',
                name: 'lookup',
                arguments: '{}',
                state: 'input-complete',
              },
            ],
          },
        ] satisfies Array<UIMessage>,
        activeRun: null,
        interrupts: { runId: 'run-1', pending: [structuredClone(pending)] },
      }))
      const contexts: Array<RunAgentInputContext | undefined> = []
      const client = new ChatClient({
        threadId: 'thread-1',
        tools: [lookupDefinition.client(execute)],
        persistence: true,
        connection: {
          hydrate,
          async *connect(_messages, _data, _signal, context) {
            contexts.push(context)
            if (contexts.length === 1) throw new Error('lost resume')
            const runId = context?.runId ?? 'run-2'
            const threadId = 'thread-1'
            yield { type: EventType.RUN_STARTED, runId, threadId, timestamp: 1 }
            yield {
              type: EventType.RUN_FINISHED,
              runId,
              threadId,
              timestamp: 2,
              outcome: { type: 'success' },
            }
          },
          async *joinRun() {},
        },
      })
      try {
        client.attach()
        await vi.waitFor(() => {
          expect(hydrate).toHaveBeenCalledTimes(2)
          expect(client.getIsHydrating()).toBe(false)
          expect(client.getInterruptState().resuming).toBe(false)
        })
        expect(execute).toHaveBeenCalledTimes(1)
        expect(client.getInterruptState().interruptErrors[0]?.code).toBe(
          'transport',
        )
        client.retryInterrupts()
        await vi.waitFor(() => expect(client.getResumeState()).toBeNull())
        expect(contexts).toHaveLength(2)
        expect(contexts[1]?.resume).toEqual(contexts[0]?.resume)
        expect(contexts[1]?.resume?.[0]?.payload).toEqual({
          accountId: 'original',
        })
        expect(execute).toHaveBeenCalledTimes(1)
      } finally {
        client.dispose()
      }
    },
  )

  it('publishes the shared immutable interrupt state callback', () => {
    const onInterruptStateChange = vi.fn()
    const interrupt = genericDescriptor('generic-1')

    const client = new ChatClient({
      threadId: 'thread-1',
      connection: { async *connect() {} },
      onInterruptStateChange,
      initialResumeSnapshot: {
        resumeState: { threadId: 'thread-1', runId: 'run-1' },
        pendingInterrupts: [interrupt],
      },
    })

    expect(onInterruptStateChange).toHaveBeenLastCalledWith(
      client.getInterruptState(),
      { source: 'hydrate' },
    )
  })

  it('reports source hydrate when a client-tool interrupt is restored', async () => {
    const onInterruptStateChange = vi.fn()
    const outputSchemaHash = hashSchemaInput(lookupDefinition.outputSchema)
    const client = new ChatClient({
      threadId: 'thread-1',
      connection: { async *connect() {} },
      tools,
      onInterruptStateChange,
      initialResumeSnapshot: {
        resumeState: { threadId: 'thread-1', runId: 'run-1' },
        pendingInterrupts: [
          descriptor({
            v: INTERRUPT_BINDING_VERSION,
            kind: 'client-tool-execution',
            interruptId: 'client-1',
            interruptedRunId: 'run-1',
            generation: 1,
            toolName: 'lookup',
            toolCallId: 'call-2',
            outputSchemaHash,
            responseSchemaHash: outputSchemaHash,
          }),
        ],
      },
    })

    // Restored client-tool items stay internal, but their hydration still
    // publishes the state-change callback that lets an app recover the batch.
    expect(client.getInterrupts()).toEqual([])
    expect(client.getSnapshot().isLoading).toBe(false)
    expect(client.getSnapshot().interruptState.hasPendingInterrupts).toBe(true)
    await expect(client.sendMessage('later')).rejects.toThrow(
      'cannot send normal input while pending interrupts exist',
    )
    expect(onInterruptStateChange).toHaveBeenLastCalledWith(
      client.getInterruptState(),
      { source: 'hydrate' },
    )
  })

  it('reports source hydrate when a first-party generic interrupt is restored', () => {
    const onInterruptStateChange = vi.fn()
    const approval = defineInterrupt({
      id: 'approval',
      responseSchema: z.object({ answer: z.number() }),
    })
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'generic',
      interruptId: 'generic_review_one',
      interruptedRunId: 'run-1',
      generation: 0,
      definitionId: 'approval',
      key: 'one',
      batchIndex: 0,
      responseSchemaHash: digestInterruptJson(
        canonicalInterruptJson(
          convertSchemaToJsonSchema(approval.responseSchema),
        ),
      ),
    }
    const client = new ChatClient({
      threadId: 'thread-1',
      connection: { async *connect() {} },
      interrupts: [approval],
      onInterruptStateChange,
      initialResumeSnapshot: {
        resumeState: { threadId: 'thread-1', runId: 'run-1' },
        pendingInterrupts: [descriptor(binding)],
      },
    })

    expect(client.getInterrupts()[0]?.kind).toBe('generic')
    expect(onInterruptStateChange).toHaveBeenLastCalledWith(
      client.getInterruptState(),
      { source: 'hydrate' },
    )
  })

  it('keeps a running client tool across stop and reattach', async () => {
    const execute = vi.fn(() => new Promise<never>(() => {}))
    const outputSchemaHash = hashSchemaInput(lookupDefinition.outputSchema)
    const pending = descriptor({
      v: INTERRUPT_BINDING_VERSION,
      kind: 'client-tool-execution',
      interruptId: 'client-1',
      interruptedRunId: 'run-1',
      generation: 1,
      toolName: 'lookup',
      toolCallId: 'call-1',
      outputSchemaHash,
      responseSchemaHash: outputSchemaHash,
    })
    const hydrate = vi.fn(async () => ({
      messages: [],
      activeRun: null,
      interrupts: { runId: 'run-1', pending: [pending] },
    }))
    const client = new ChatClient({
      threadId: 'thread-1',
      persistence: true,
      tools: [lookupDefinition.client(execute)],
      connection: { hydrate, async *connect() {}, async *joinRun() {} },
    })
    try {
      client.attach()
      await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
      client.stop()
      await settle()
      client.detach()
      client.attach()
      await vi.waitFor(() => {
        expect(hydrate).toHaveBeenCalledTimes(2)
        expect(client.getIsHydrating()).toBe(false)
      })
      expect(execute).toHaveBeenCalledTimes(1)
    } finally {
      client.dispose()
    }
  })

  it.each(['external', 'inside execute'])(
    'does not repeat a pending tool or block a later join after clear (%s)',
    async (mode) => {
      let nextRun = false
      let joined: string | undefined
      const execute = vi.fn(() => {
        if (mode === 'inside execute') client.clear()
        return new Promise<never>(() => {})
      })
      const client = new ChatClient({
        threadId: 'thread-1',
        persistence: true,
        tools: [lookupDefinition.client(execute)],
        connection: {
          async *connect() {},
          async hydrate() {
            return {
              messages: [],
              activeRun: nextRun ? { runId: 'run-2', status: 'running' } : null,
              interrupts: nextRun
                ? null
                : { runId: 'run-1', pending: [pendingLookup()] },
            }
          },
          async *joinRun(runId) {
            joined = runId
            yield {
              type: EventType.RUN_FINISHED,
              runId,
              threadId: 'thread-1',
              timestamp: 1,
              outcome: { type: 'success' },
            }
          },
        },
      })
      try {
        client.attach()
        await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
        if (mode === 'external') client.clear()
        client.detach()
        client.attach()
        await vi.waitFor(() =>
          expect(client.getInterruptDescriptors()).toHaveLength(1),
        )
        expect(execute).toHaveBeenCalledTimes(1)
        client.detach()
        nextRun = true
        client.attach()
        await vi.waitFor(() => {
          expect(joined).toBe('run-2')
          expect(client.getStatus()).toBe('ready')
          expect(client.getIsLoading()).toBe(false)
          expect(client.getCurrentRunId()).toBeNull()
        })
      } finally {
        client.dispose()
      }
    },
  )

  it('does not start another pending tool from an abort listener during clear', async () => {
    const second = toolDefinition({
      name: 'second',
      description: 'Second lookup',
      outputSchema: lookupDefinition.outputSchema,
    })
    const execute = vi.fn(() => ({ accountId: 'unexpected' }))
    const first = lookupDefinition.client((_input, ctx) => {
      ctx?.abortSignal?.addEventListener('abort', () => {
        client.updateOptions({ tools: [first, second.client(execute)] })
      })
      return new Promise<never>(() => {})
    })
    const hash = hashSchemaInput(second.outputSchema)
    const pending = descriptor({
      v: INTERRUPT_BINDING_VERSION,
      kind: 'client-tool-execution',
      interruptId: 'client-2',
      interruptedRunId: 'run-1',
      generation: 1,
      toolName: 'second',
      toolCallId: 'call-2',
      outputSchemaHash: hash,
      responseSchemaHash: hash,
    })
    const client = new ChatClient({
      threadId: 'thread-1',
      persistence: true,
      tools: [first, second.client()],
      connection: {
        async *connect() {},
        async hydrate() {
          return {
            messages: [],
            activeRun: null,
            interrupts: { runId: 'run-1', pending: [pendingLookup(), pending] },
          }
        },
      },
    })
    try {
      client.attach()
      await vi.waitFor(() =>
        expect(client.getInterruptDescriptors()).toHaveLength(2),
      )
      client.clear()
      expect(execute).not.toHaveBeenCalled()
    } finally {
      client.dispose()
    }
  })

  async function startPendingLookup() {
    let resolveTool!: (value: { accountId: string }) => void
    let rejectToolExecution!: (reason: unknown) => void
    const toolResult = new Promise<{ accountId: string }>((resolve, reject) => {
      resolveTool = resolve
      rejectToolExecution = reject
    })
    let signal: AbortSignal | undefined
    const lookup = lookupDefinition.client((_input, context) => {
      signal = context?.abortSignal
      return toolResult
    })
    const responseSchema =
      convertSchemaToJsonSchema(lookupDefinition.outputSchema) ?? {}
    const outputSchemaHash = hashSchemaInput(lookupDefinition.outputSchema)
    const responseSchemaHash = digestInterruptJson(
      canonicalInterruptJson(responseSchema),
    )
    const contexts: Array<RunAgentInputContext | undefined> = []
    let releaseFirstRun!: () => void
    const firstRunHold = new Promise<void>((resolve) => {
      releaseFirstRun = resolve
    })
    let calls = 0
    const connection: ConnectConnectionAdapter = {
      async *connect(_messages, _data, _signal, context) {
        contexts.push(context)
        calls++
        const runId = context?.runId ?? `run-${calls}`
        const threadId = context?.threadId ?? 'thread-1'
        yield {
          type: EventType.RUN_STARTED,
          runId,
          threadId,
          timestamp: Date.now(),
        }
        if (calls === 1) {
          yield {
            type: EventType.TOOL_CALL_START,
            toolCallId: 'call-1',
            toolCallName: 'lookup',
            timestamp: Date.now(),
          }
          yield {
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: 'call-1',
            delta: '{}',
            timestamp: Date.now(),
          }
          const binding: InterruptBinding = {
            v: INTERRUPT_BINDING_VERSION,
            kind: 'client-tool-execution',
            interruptId: 'client-1',
            interruptedRunId: runId,
            generation: 0,
            toolName: 'lookup',
            toolCallId: 'call-1',
            outputSchemaHash,
            responseSchemaHash,
          }
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            timestamp: Date.now(),
            outcome: {
              type: 'interrupt',
              interrupts: [
                descriptor(binding, {
                  responseSchema,
                  metadata: {
                    kind: 'client_tool',
                    toolName: 'lookup',
                    input: {},
                    'tanstack:interruptBinding': binding,
                  },
                }),
              ],
            },
          }
          await firstRunHold
          return
        }
        yield {
          type: EventType.TEXT_MESSAGE_START,
          messageId: `msg-${calls}`,
          role: 'assistant',
          timestamp: Date.now(),
        }
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: `msg-${calls}`,
          delta: 'ok',
          timestamp: Date.now(),
        }
        yield {
          type: EventType.TEXT_MESSAGE_END,
          messageId: `msg-${calls}`,
          timestamp: Date.now(),
        }
        yield {
          type: EventType.RUN_FINISHED,
          runId,
          threadId,
          timestamp: Date.now(),
          outcome: { type: 'success' },
        }
      },
    }
    const client = new ChatClient({
      connection,
      threadId: 'thread-1',
      tools: [lookup],
    })

    const send = client.sendMessage('start')
    await vi.waitFor(() => expect(client.getResumeState()).not.toBeNull())

    return {
      client,
      contexts,
      send,
      signal,
      resolveTool,
      rejectToolExecution,
      releaseFirstRun,
    }
  }

  it.each(['resolve', 'reject', 'cancel'])(
    'releases the fallback abort listener on %s',
    async (outcome) => {
      vi.stubGlobal('AbortSignal', { any: undefined })
      try {
        const {
          client,
          send,
          signal,
          resolveTool,
          rejectToolExecution,
          releaseFirstRun,
        } = await startPendingLookup()
        const shared = client['clientToolAbortController'].signal
        expect(getEventListeners(shared, 'abort')).toHaveLength(1)
        releaseFirstRun()
        if (outcome === 'cancel') client.cancelInterrupts()
        else if (outcome === 'reject') rejectToolExecution(new Error('failed'))
        else resolveTool({ accountId: 'account-1' })
        await send
        expect(signal?.aborted).toBe(outcome === 'cancel')
        expect(getEventListeners(shared, 'abort')).toHaveLength(0)
      } finally {
        vi.unstubAllGlobals()
      }
    },
  )

  it.each(['resolve', 'reject'])(
    'cancels a pending client tool and ignores a late %s',
    async (outcome) => {
      const {
        client,
        contexts,
        send,
        signal,
        resolveTool,
        rejectToolExecution,
        releaseFirstRun,
      } = await startPendingLookup()
      releaseFirstRun()
      client.cancelInterrupts()
      await vi.waitFor(() => expect(contexts).toHaveLength(2))
      expect(signal?.aborted).toBe(true)
      expect(contexts[1]?.resume).toEqual([
        { interruptId: 'client-1', status: 'cancelled' },
      ])
      await send
      await vi.waitFor(() => expect(client.getResumeState()).toBeNull())
      const messages = structuredClone(client.getMessages())
      if (outcome === 'resolve') resolveTool({ accountId: 'late' })
      else rejectToolExecution(new Error('late'))
      await settle()
      expect(client.getMessages()).toEqual(messages)
      expect(contexts).toHaveLength(2)
    },
  )

  it('discards a client tool result cancelled during output validation', async () => {
    const { client, contexts, send, resolveTool, releaseFirstRun } =
      await startPendingLookup()
    resolveTool({ accountId: 'late' })
    // The tool has returned, but its schema has not finished validation.
    await Promise.resolve()
    client.cancelInterrupts()
    releaseFirstRun()
    await send
    await vi.waitFor(() => expect(client.getResumeState()).toBeNull())
    expect(contexts[1]?.resume).toEqual([
      { interruptId: 'client-1', status: 'cancelled' },
    ])
    const call = client
      .getMessages()
      .flatMap((message) => message.parts)
      .find((part) => part.type === 'tool-call')
    expect(call?.output).toBeUndefined()
  })

  it.each([
    ['a client-tool success lands after Stop', 'resolve-after'],
    ['a client-tool error lands after Stop', 'reject-after'],
    ['a native resume is queued before Stop', 'resolve-before'],
    ['addToolResult is called after Stop', 'add-result-after'],
  ] as const)('does not continue when %s', async (_label, toolTiming) => {
    const {
      client,
      contexts,
      send,
      resolveTool,
      rejectToolExecution,
      releaseFirstRun,
    } = await startPendingLookup()
    if (toolTiming === 'resolve-before') {
      resolveTool({ accountId: 'account-1' })
      await vi.waitFor(() =>
        expect(client.getInterruptState().resuming).toBe(true),
      )
    }
    const messagesAtStop = structuredClone(client.getMessages())
    client.stop()
    if (toolTiming === 'resolve-after' || toolTiming === 'add-result-after') {
      resolveTool({ accountId: 'account-1' })
    } else if (toolTiming === 'reject-after') {
      rejectToolExecution(new Error('tool failed'))
    }
    releaseFirstRun()
    await send
    await settle()

    if (toolTiming === 'add-result-after') {
      await client.addToolResult({
        toolCallId: 'call-1',
        tool: 'lookup',
        output: { accountId: 'late-result' },
        state: 'output-available',
      })
      await settle()
    }

    expect(contexts).toHaveLength(1)
    expect(client.getMessages()).toEqual(messagesAtStop)
    expect(client.getResumeState()).toBeNull()
    expect(client.getInterruptState()).toMatchObject({
      interrupts: [],
      interruptErrors: [],
      resuming: false,
    })

    await client.sendMessage('later')
    expect(contexts).toHaveLength(2)
    expect(contexts[1]?.parentRunId).toBeUndefined()
    expect(contexts[1]?.resume).toBeUndefined()
  })

  it('owns one immutable interrupt state and resumes with a fresh child run', async () => {
    const contexts: Array<RunAgentInputContext | undefined> = []
    const sentMessages: Array<Array<ModelMessage> | Array<UIMessage>> = []
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'generic',
      interruptId: 'generic-1',
      interruptedRunId: 'placeholder',
      generation: 4,
      responseSchemaHash: 'none',
    }
    let call = 0
    const connection: ConnectConnectionAdapter = {
      async *connect(messages, _data, _signal, context) {
        contexts.push(context)
        sentMessages.push(messages)
        call++
        const runId = context?.runId ?? `run-${call}`
        const threadId = context?.threadId ?? 'thread-1'
        yield {
          type: EventType.RUN_STARTED,
          runId,
          threadId,
          timestamp: Date.now(),
        }
        if (call === 1) {
          binding.interruptedRunId = runId
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            timestamp: Date.now(),
            outcome: {
              type: 'interrupt',
              interrupts: [descriptor(binding)],
            },
          }
          return
        }
        yield {
          type: EventType.RUN_FINISHED,
          runId,
          threadId,
          timestamp: Date.now(),
          outcome: { type: 'success' },
        }
      },
    }
    const onInterruptStateChange = vi.fn()
    const client = new ChatClient({
      connection,
      threadId: 'thread-1',
      onInterruptStateChange,
    })

    await client.sendMessage('start')
    expect(onInterruptStateChange).toHaveBeenLastCalledWith(
      client.getInterruptState(),
      { source: 'live' },
    )
    const state = client.getInterruptState()
    expect(Object.isFrozen(state)).toBe(true)
    expect(client.getInterrupts()).toBe(state.interrupts)
    const item = state.interrupts[0]
    if (item?.kind !== 'generic') throw new Error('Expected generic interrupt')
    item.resolveInterrupt({ answer: 42 })

    await vi.waitFor(() => expect(contexts).toHaveLength(2))
    expect(contexts[1]).toMatchObject({
      threadId: 'thread-1',
      parentRunId: contexts[0]?.runId,
      resume: [
        {
          interruptId: 'generic-1',
          status: 'resolved',
          payload: { answer: 42 },
        },
      ],
    })
    expect(contexts[1]?.runId).not.toBe(contexts[0]?.runId)
    expect(sentMessages[1]).not.toEqual([])
    expect(sentMessages[1]).toEqual(sentMessages[0])
  })

  it('sends first-party continuation on resume metadata', async () => {
    const approval = defineInterrupt({
      id: 'approval',
      responseSchema: z.object({ answer: z.number() }),
    })
    const contexts: Array<RunAgentInputContext | undefined> = []
    const binding: InterruptBinding = {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'generic',
      interruptId: 'generic_review_one',
      interruptedRunId: 'placeholder',
      generation: 0,
      definitionId: 'approval',
      key: 'one',
      batchIndex: 0,
      responseSchemaHash: digestInterruptJson(
        canonicalInterruptJson(
          convertSchemaToJsonSchema(approval.responseSchema),
        ),
      ),
    }
    let call = 0
    const connection: ConnectConnectionAdapter = {
      async *connect(_messages, _data, _signal, context) {
        contexts.push(context)
        call++
        const runId = context?.runId ?? `run-${call}`
        const threadId = context?.threadId ?? 'thread-1'
        yield {
          type: EventType.RUN_STARTED,
          runId,
          threadId,
          timestamp: Date.now(),
        }
        if (call === 1) {
          binding.interruptedRunId = runId
          binding.interruptId = `generic_${runId}_approval_one`
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            timestamp: Date.now(),
            outcome: {
              type: 'interrupt',
              interrupts: [
                descriptor(binding, {
                  responseSchema: convertSchemaToJsonSchema(
                    approval.responseSchema,
                  ),
                }),
              ],
            },
          }
          return
        }
        yield {
          type: EventType.RUN_FINISHED,
          runId,
          threadId,
          timestamp: Date.now(),
          outcome: { type: 'success' },
        }
      },
    }
    const client = new ChatClient({
      connection,
      threadId: 'thread-1',
      interrupts: [approval],
    })

    await client.sendMessage('start')
    const item = client.getInterrupts()[0]
    if (item?.kind !== 'generic') throw new Error('Expected generic interrupt')
    item.resolveInterrupt({ answer: 42 })

    await vi.waitFor(() => expect(contexts).toHaveLength(2))
    expect(contexts[1]).toMatchObject({
      threadId: 'thread-1',
      parentRunId: contexts[0]?.runId,
      resume: [
        {
          interruptId: binding.interruptId,
          status: 'resolved',
          payload: { answer: 42 },
          metadata: {
            'tanstack:interruptContinuation': {
              v: 1,
              definitionId: 'approval',
              key: 'one',
              batchIndex: 0,
              reason: 'confirmation',
              message: '',
              responseSchemaHash: binding.responseSchemaHash,
            },
          },
        },
      ],
    })
  })

  it('does not auto-send after a completed tool when a generic interrupt is pending', async () => {
    const review = defineInterrupt({
      id: 'review-plan',
      responseSchema: z.object({ approved: z.boolean() }),
    })
    const contexts: Array<RunAgentInputContext | undefined> = []
    let call = 0
    const connection: ConnectConnectionAdapter = {
      async *connect(
        _messages,
        _data,
        _signal,
        context,
      ): AsyncGenerator<StreamChunk> {
        contexts.push(context)
        call++
        const runId = context?.runId ?? `run-${call}`
        const threadId = context?.threadId ?? 'thread-1'
        yield {
          type: EventType.RUN_STARTED,
          runId,
          threadId,
          timestamp: Date.now(),
        }
        if (call === 1) {
          const interruptId = `generic_${runId}_review`
          yield {
            type: EventType.TOOL_CALL_START,
            toolCallId: 'call-inspect',
            toolCallName: 'inspectPlan',
            timestamp: Date.now(),
          }
          yield {
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: 'call-inspect',
            delta: '{"planId":"PLAN-42"}',
            timestamp: Date.now(),
          }
          yield {
            type: EventType.TOOL_CALL_END,
            toolCallId: 'call-inspect',
            timestamp: Date.now(),
          }
          yield {
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: 'call-inspect',
            messageId: 'tool-result-inspect',
            content: '{"inspected":true,"planId":"PLAN-42"}',
            timestamp: Date.now(),
          }
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            timestamp: Date.now(),
            outcome: {
              type: 'interrupt',
              interrupts: [
                descriptor(
                  {
                    v: INTERRUPT_BINDING_VERSION,
                    kind: 'generic',
                    interruptId,
                    interruptedRunId: runId,
                    generation: 0,
                    definitionId: 'review-plan',
                    key: 'afterTools-review',
                    batchIndex: 0,
                    responseSchemaHash: digestInterruptJson(
                      canonicalInterruptJson(
                        convertSchemaToJsonSchema(review.responseSchema),
                      ),
                    ),
                  },
                  { reason: 'review_required' },
                ),
              ],
            },
          }
          return
        }
        throw new Error(`unexpected extra connect call ${call}`)
      },
    }
    const client = new ChatClient({
      connection,
      threadId: 'thread-1',
      interrupts: [review],
    })

    await client.sendMessage('inspect')
    await vi.waitFor(() => expect(client.getInterrupts()).toHaveLength(1))
    await Promise.resolve()
    await Promise.resolve()
    expect(call).toBe(1)
    expect(contexts[0]?.resume).toBeUndefined()
    expect(contexts[0]?.parentRunId).toBeUndefined()
  })

  it('does not auto-send after rejecting an afterTools generic interrupt', async () => {
    const review = defineInterrupt({
      id: 'review-plan',
      responseSchema: z.object({ approved: z.boolean() }),
    })
    let call = 0
    const connection: ConnectConnectionAdapter = {
      async *connect(
        _messages,
        _data,
        _signal,
        context,
      ): AsyncGenerator<StreamChunk> {
        call++
        const runId = context?.runId ?? `run-${call}`
        const threadId = context?.threadId ?? 'thread-1'
        yield {
          type: EventType.RUN_STARTED,
          runId,
          threadId,
          timestamp: Date.now(),
        }
        if (call === 1) {
          const interruptId = `generic_${runId}_review`
          yield {
            type: EventType.TOOL_CALL_START,
            toolCallId: 'call-inspect',
            toolCallName: 'inspectPlan',
            timestamp: Date.now(),
          }
          yield {
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: 'call-inspect',
            delta: '{"planId":"PLAN-42"}',
            timestamp: Date.now(),
          }
          yield {
            type: EventType.TOOL_CALL_END,
            toolCallId: 'call-inspect',
            timestamp: Date.now(),
          }
          yield {
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: 'call-inspect',
            messageId: 'tool-result-inspect',
            content: '{"inspected":true,"planId":"PLAN-42"}',
            timestamp: Date.now(),
          }
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            timestamp: Date.now(),
            outcome: {
              type: 'interrupt',
              interrupts: [
                descriptor(
                  {
                    v: INTERRUPT_BINDING_VERSION,
                    kind: 'generic',
                    interruptId,
                    interruptedRunId: runId,
                    generation: 0,
                    definitionId: 'review-plan',
                    key: 'afterTools-review',
                    batchIndex: 0,
                    responseSchemaHash: digestInterruptJson(
                      canonicalInterruptJson(
                        convertSchemaToJsonSchema(review.responseSchema),
                      ),
                    ),
                  },
                  { reason: 'review_required' },
                ),
              ],
            },
          }
          return
        }
        yield {
          type: EventType.RUN_FINISHED,
          runId,
          threadId,
          timestamp: Date.now(),
          metadata: { tanstack: { finishReason: 'stop' } },
          outcome: { type: 'success' },
        }
      },
    }
    const client = new ChatClient({
      connection,
      threadId: 'thread-1',
      interrupts: [review],
    })

    await client.sendMessage('inspect')
    const item = client.getInterrupts()[0]
    if (item?.kind !== 'generic') throw new Error('Expected generic interrupt')
    item.resolveInterrupt({ approved: false })
    await vi.waitFor(() => expect(call).toBe(2))
    await Promise.resolve()
    await Promise.resolve()
    expect(call).toBe(2)
    expect(client.getInterrupts()).toHaveLength(0)
  })

  it('resumes a hydrated ephemeral batch with full history in a fresh child run', async () => {
    const contexts: Array<RunAgentInputContext | undefined> = []
    const sentMessages: Array<Array<ModelMessage> | Array<UIMessage>> = []
    let calls = 0
    const connection: ConnectConnectionAdapter = {
      async *connect(messages, _data, _signal, context) {
        contexts.push(context)
        sentMessages.push(messages)
        calls++
        const runId = context?.runId ?? `run-${calls}`
        if (calls === 1) {
          yield {
            type: EventType.RUN_FINISHED,
            threadId: 'thread-1',
            runId,
            timestamp: Date.now(),
            outcome: {
              type: 'interrupt',
              interrupts: [
                descriptor({
                  v: INTERRUPT_BINDING_VERSION,
                  kind: 'generic',
                  interruptId: 'first',
                  interruptedRunId: runId,
                  generation: 1,
                  responseSchemaHash: 'none',
                }),
                descriptor({
                  v: INTERRUPT_BINDING_VERSION,
                  kind: 'generic',
                  interruptId: 'second',
                  interruptedRunId: runId,
                  generation: 1,
                  responseSchemaHash: 'none',
                }),
              ],
            },
          }
          return
        }
        yield {
          type: EventType.RUN_FINISHED,
          threadId: 'thread-1',
          runId,
          timestamp: Date.now(),
          outcome: { type: 'success' },
        }
      },
    }
    const client = new ChatClient({ connection, threadId: 'thread-1' })

    await client.sendMessage('start')
    const visited: Array<string> = []
    client.resolveInterrupts((interrupt) => {
      visited.push(interrupt.id)
      interrupt.cancel()
      return undefined
    })

    await vi.waitFor(() => expect(contexts).toHaveLength(2))
    expect(visited).toEqual(['first', 'second'])
    expect(contexts[1]).toMatchObject({
      threadId: 'thread-1',
      parentRunId: contexts[0]?.runId,
      resume: [
        { interruptId: 'first', status: 'cancelled' },
        { interruptId: 'second', status: 'cancelled' },
      ],
    })
    expect(contexts[1]?.runId).not.toBe(contexts[0]?.runId)
    expect(sentMessages[1]).not.toEqual([])
    expect(sentMessages[1]).toEqual(sentMessages[0])
  })

  it('hydrates V2 fallback descriptors when recovery is unavailable', () => {
    const fallback = genericDescriptor('fallback')
    const malformed = JSON.parse(
      JSON.stringify({
        resumeState: { threadId: 'thread-1', runId: 'run-1' },
        pendingInterrupts: [fallback],
        interruptState: {
          recoveryState: {
            schemaVersion: 1,
            state: 'pending',
            threadId: 'other-thread',
            interruptedRunId: 'run-1',
            generation: 99,
            pendingInterrupts: [],
          },
          drafts: [],
        },
      }),
    )
    const client = new ChatClient({
      threadId: 'thread-1',
      connection: { async *connect() {} },
      initialResumeSnapshot: malformed,
    })

    expect(client.getResumeState()).toEqual({
      threadId: 'thread-1',
      runId: 'run-1',
    })
    expect(client.getInterrupts().map((item) => item.id)).toEqual(['fallback'])
    expect(client.getInterruptState().interruptErrors).toEqual([])
  })

  it.each([
    ['null recovery state', { recoveryState: null, drafts: [] }],
    ['array recovery state', { recoveryState: [], drafts: [] }],
    [
      'invalid drafts',
      {
        recoveryState: {
          schemaVersion: 1,
          state: 'pending',
          threadId: 'thread-1',
          interruptedRunId: 'run-1',
          generation: 1,
          pendingInterrupts: [],
        },
        drafts: { interruptId: 'not-an-array' },
      },
    ],
  ])(
    'hydrates fallback descriptors for malformed V2 %s without losing resume state',
    (_label, interruptState) => {
      const malformed = JSON.parse(
        JSON.stringify({
          resumeState: { threadId: 'thread-1', runId: 'run-1' },
          pendingInterrupts: [genericDescriptor('fallback')],
          interruptState,
        }),
      )

      let client: ChatClient | undefined
      expect(() => {
        client = new ChatClient({
          threadId: 'thread-1',
          connection: { async *connect() {} },
          initialResumeSnapshot: malformed,
        })
      }).not.toThrow()
      expect(client?.getResumeState()).toEqual({
        threadId: 'thread-1',
        runId: 'run-1',
      })
      expect(client?.getInterrupts().map((item) => item.id)).toEqual([
        'fallback',
      ])
      expect(client?.getInterruptState().interruptErrors).toEqual([])
    },
  )
})

describe('InterruptManager server-only tool approvals', () => {
  // A tool only the server knows, like an MCP tool gated with needsApproval.
  async function serverApprovalInterrupts(
    approvalSchema?: StandardSchemaV1,
  ): Promise<ReadonlyArray<Interrupt>> {
    const deleteNote = toolDefinition({
      name: 'delete_note',
      description: 'Delete a note by id',
      inputSchema: z.object({ id: z.string() }),
      needsApproval: true,
      ...(approvalSchema ? { approvalSchema } : {}),
    }).server(({ id }) => Promise.resolve(`deleted ${id}`))
    const chunks = [
      {
        type: EventType.RUN_STARTED,
        runId: 'r1',
        threadId: 't1',
        timestamp: 1,
      },
      {
        type: EventType.TOOL_CALL_START,
        toolCallId: 'call-1',
        toolCallName: 'delete_note',
        timestamp: 1,
      },
      {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: 'call-1',
        delta: '{"id":"n1"}',
        timestamp: 1,
      },
      { type: EventType.TOOL_CALL_END, toolCallId: 'call-1', timestamp: 1 },
      {
        type: EventType.RUN_FINISHED,
        runId: 'r1',
        threadId: 't1',
        finishReason: 'tool_calls',
        timestamp: 1,
      },
    ] as Array<StreamChunk>
    const adapter: AnyTextAdapter = {
      kind: 'text',
      name: 'server-approval-test',
      model: 'test-model',
      '~types': {
        providerOptions: {},
        inputModalities: ['text'],
        messageMetadataByModality: {
          text: undefined,
          image: undefined,
          audio: undefined,
          video: undefined,
          document: undefined,
        },
        toolCapabilities: [],
        toolCallMetadata: undefined,
        systemPromptMetadata: undefined,
      },
      chatStream: () =>
        (async function* () {
          await Promise.resolve()
          for (const chunk of chunks) yield chunk
        })(),
      structuredOutput: () => Promise.resolve({ data: {}, rawText: '{}' }),
    }
    for await (const chunk of chat({
      adapter,
      messages: [{ role: 'user', content: 'delete n1' }],
      tools: [deleteNote],
      runId: 'r1',
      threadId: 't1',
    })) {
      if (
        chunk.type === EventType.RUN_FINISHED &&
        chunk.outcome?.type === 'interrupt'
      ) {
        return chunk.outcome.interrupts
      }
    }
    throw new Error('Expected an interrupt terminal.')
  }

  function hydrate(
    interrupts: ReadonlyArray<Interrupt>,
    clientTools: ReadonlyArray<AnyClientTool> = [],
  ) {
    const submit = vi.fn(
      async (_submission: InterruptManagerSubmission) => undefined,
    )
    const manager = new InterruptManager({ tools: clientTools, submit })
    manager.hydrate({
      threadId: 't1',
      interruptedRunId: 'r1',
      generation: 0,
      interrupts,
    })
    return { manager, submit }
  }

  it('surfaces a server-only approval as server-tool-approval and submits the decision', async () => {
    const { manager, submit } = hydrate(await serverApprovalInterrupts())

    const item = manager.getInterrupts()[0]
    if (item?.kind !== 'server-tool-approval') {
      throw new Error(`Expected server-tool-approval, got ${item?.kind}`)
    }
    expect(item.canResolve).toBe(true)
    expect(item.toolName).toBe('delete_note')
    expect(item.toolCallId).toBe('call-1')
    expect(item.originalArgs).toEqual({ id: 'n1' })
    expect(item.inputSchema).toMatchObject({
      type: 'object',
      properties: { id: { type: 'string' } },
    })

    item.resolveInterrupt(true)
    await settle()
    expect(submit.mock.calls[0]?.[0].resolutions).toEqual([
      { interruptId: item.id, status: 'resolved', payload: { approved: true } },
    ])
  })

  it('drops an input schema that does not match the binding hash', async () => {
    const tampered = (await serverApprovalInterrupts()).map((interrupt) => ({
      ...interrupt,
      metadata: {
        ...interrupt.metadata,
        inputSchema: { type: 'object', properties: { other: {} } },
      },
    }))
    const item = hydrate(tampered).manager.getInterrupts()[0]
    expect(item?.kind).toBe('server-tool-approval')
    expect(item && 'inputSchema' in item).toBe(false)
  })

  it('approves a server-only approval with boolean bulk resolution', async () => {
    const { manager, submit } = hydrate(await serverApprovalInterrupts())
    const id = manager.getInterrupts()[0]?.id

    manager.resolve(false)
    expect(manager.getInterruptErrors()).toEqual([])
    expect(submit.mock.calls[0]?.[0].resolutions).toEqual([
      { interruptId: id, status: 'resolved', payload: { approved: false } },
    ])
  })

  it('keeps a server-only approval that needs a payload generic', async () => {
    const { manager } = hydrate(
      await serverApprovalInterrupts(z.object({ reason: z.string() })),
    )
    expect(manager.getInterrupts()[0]?.kind).toBe('generic')
  })

  it('keeps a same-name client tool with different schemas generic', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const drifted = toolDefinition({
      name: 'delete_note',
      description: 'Delete a note by id',
      inputSchema: z.object({ noteId: z.number() }),
      needsApproval: true,
    }).client()
    const { manager } = hydrate(await serverApprovalInterrupts(), [drifted])
    expect(manager.getInterrupts()[0]?.kind).toBe('generic')
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
