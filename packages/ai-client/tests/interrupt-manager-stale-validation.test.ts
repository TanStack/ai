import { describe, expect, it, vi } from 'vitest'
import {
  INTERRUPT_BINDING_VERSION,
  canonicalInterruptJson,
  digestInterruptJson,
  hashSchemaInput,
} from '@tanstack/ai/client'
import { InterruptManager } from '../src/interrupt-manager'

describe('InterruptManager stale async validation', () => {
  function setup() {
    let resolveValidation: (result: {
      issues: ReadonlyArray<{ message: string }>
    }) => void = () => {}

    const asyncSchema = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: () =>
          new Promise<{ issues: ReadonlyArray<{ message: string }> }>(
            (resolve) => {
              resolveValidation = resolve
            },
          ),
      },
    }

    const onChange = vi.fn()
    const manager = new InterruptManager({
      tools: [
        {
          __toolSide: 'client',
          name: 'ask',
          description: 'Ask user',
          outputSchema: asyncSchema,
        } as any,
      ],
      onSubmit: vi.fn(),
      onChange,
    })

    const hydrateBatch = (runId: string) => {
      manager.hydrate({
        threadId: 'thread-1',
        interruptedRunId: runId,
        generation: 0,
        interrupts: [
          {
            id: `client_tool_tc_${runId}`,
            reason: 'tanstack:client_tool_execution',
            toolCallId: `tc_${runId}`,
            responseSchema: {},
            metadata: {
              kind: 'client_tool',
              toolName: 'ask',
              input: { question: 'Why?' },
              'tanstack:interruptBinding': {
                v: INTERRUPT_BINDING_VERSION,
                kind: 'client-tool-execution',
                interruptId: `client_tool_tc_${runId}`,
                interruptedRunId: runId,
                generation: 0,
                toolName: 'ask',
                toolCallId: `tc_${runId}`,
                outputSchemaHash: hashSchemaInput(asyncSchema as any),
                responseSchemaHash: digestInterruptJson(
                  canonicalInterruptJson({}),
                ),
              },
            },
          },
        ],
      })
    }

    return {
      manager,
      onChange,
      hydrateBatch,
      resolveValidation: () => resolveValidation({ issues: [{ message: 'bad' }] }),
    }
  }

  it('ignores stale async validation settlement after reset()', async () => {
    const { manager, onChange, hydrateBatch, resolveValidation } = setup()
    hydrateBatch('run-1')
    expect(manager.resolveClientToolOutput('tc_run-1', { answer: 'x' })).toBe(true)

    manager.reset()
    onChange.mockClear()

    resolveValidation()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(manager.getInterruptErrors()).toEqual([])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('ignores stale async validation settlement after hydrate() replaces the batch', async () => {
    const { manager, onChange, hydrateBatch, resolveValidation } = setup()
    hydrateBatch('run-1')
    expect(manager.resolveClientToolOutput('tc_run-1', { answer: 'x' })).toBe(true)

    hydrateBatch('run-2')
    onChange.mockClear()

    resolveValidation()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(manager.getInterruptErrors()).toEqual([])
    expect(onChange).not.toHaveBeenCalled()
  })
})
