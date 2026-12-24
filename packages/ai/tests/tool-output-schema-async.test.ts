import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chat, toolDefinition } from '../src'
import { ToolCallManager } from '../src/activities/chat/tools/tool-calls'
import { fakeText } from '../src/testing'
import { ev } from './test-utils'

/** A server tool whose output schema has an async validator. */
function lookupTool(prefix: string) {
  const execute = vi.fn(({ id }: { id: string }) => ({ id: prefix + id }))
  const tool = toolDefinition({
    name: 'lookup',
    description: 'Looks up a record.',
    inputSchema: z.object({ id: z.string() }),
    outputSchema: z.object({
      id: z
        .string()
        .refine(async (value) => value.startsWith('rec_'), 'unknown record'),
    }),
  }).server(execute)
  return { tool, execute }
}

async function runChat(tool: ReturnType<typeof lookupTool>['tool']) {
  const fake = fakeText()
  fake.setResponses([
    { toolCalls: [{ name: 'lookup', input: { id: '123' } }] },
    { text: 'Done.' },
  ])
  const result = await chat({
    adapter: fake,
    threadId: 'test-thread',
    messages: [{ role: 'user', content: 'Look up 123' }],
    tools: [tool],
    stream: false,
  })
  return result.chunks.find((chunk) => chunk.type === 'TOOL_CALL_RESULT')
}

async function runManager(tool: ReturnType<typeof lookupTool>['tool']) {
  const manager = new ToolCallManager([tool])
  manager.addToolCallStartEvent(ev.toolStart('call_1', 'lookup'))
  manager.addToolCallArgsEvent(ev.toolArgs('call_1', '{"id":"123"}'))
  const run = manager.executeTools(ev.runFinished('tool_calls'))
  let next = await run.next()
  while (!next.done) next = await run.next()
  return next.value
}

describe('server tool outputSchema with an async validator', () => {
  it('chat() sends the checked result to the model', async () => {
    const { tool, execute } = lookupTool('rec_')

    const toolResult = await runChat(tool)

    expect(execute).toHaveBeenCalledTimes(1)
    expect(toolResult).toMatchObject({ content: '{"id":"rec_123"}' })
  })

  it('chat() reports the issue when the async validator rejects', async () => {
    const { tool } = lookupTool('bad_')

    const toolResult = await runChat(tool)

    expect(toolResult).toMatchObject({
      content: '{"error":"Validation failed: unknown record"}',
      metadata: { tanstack: { state: 'output-error' } },
    })
  })

  it('chat() streams an event emitted while the async validator is pending', async () => {
    let emit: (() => void) | undefined
    const tool = toolDefinition({
      name: 'lookup',
      description: 'Looks up a record.',
      inputSchema: z.object({ id: z.string() }),
      outputSchema: z.object({
        id: z.string().refine(async () => {
          await Promise.resolve()
          emit?.()
          return true
        }),
      }),
    }).server(({ id }, context) => {
      emit = () => context?.emitCustomEvent('late', { id })
      return { id }
    })
    const fake = fakeText()
    fake.setResponses([
      { toolCalls: [{ name: 'lookup', input: { id: '123' } }] },
      { text: 'Done.' },
    ])

    const { chunks } = await chat({
      adapter: fake,
      threadId: 'test-thread',
      messages: [{ role: 'user', content: 'Look up 123' }],
      tools: [tool],
      stream: false,
    })

    expect(chunks).toContainEqual(
      expect.objectContaining({ type: 'CUSTOM', name: 'late' }),
    )
  })

  it('ToolCallManager returns the checked result', async () => {
    const results = await runManager(lookupTool('rec_').tool)

    expect(results).toMatchObject([{ content: '{"id":"rec_123"}' }])
  })

  it('ToolCallManager reports the issue when the async validator rejects', async () => {
    const results = await runManager(lookupTool('bad_').tool)

    expect(results).toMatchObject([
      {
        content:
          'Error executing tool: Output validation failed for tool lookup: Validation failed: unknown record',
      },
    ])
  })
})
