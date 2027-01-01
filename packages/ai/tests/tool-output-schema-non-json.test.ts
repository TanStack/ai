import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { chat, toolDefinition } from '../src'
import { fakeText } from '../src/testing'

describe('tool outputSchema without JSON Schema representation', () => {
  it('allows chat() when a server tool outputSchema contains z.custom() and the tool is not called', async () => {
    const lookupTool = toolDefinition({
      name: 'lookup',
      description: 'Looks up a record.',
      inputSchema: z.object({ id: z.string() }),
      outputSchema: z.object({
        id: z.custom<`rec_${string}`>(
          (value) => typeof value === 'string' && value.startsWith('rec_'),
        ),
      }),
    }).server(({ id }) => ({ id: `rec_${id}` as const }))

    const fake = fakeText()
    let seenOutputSchema: unknown = 'missing'
    fake.setResponses([
      ({ request }) => {
        seenOutputSchema = request.tools?.[0]?.outputSchema
        return { text: 'Hello.' }
      },
    ])

    const result = await chat({
      adapter: fake,
      threadId: 'test-thread',
      messages: [{ role: 'user', content: 'Hi' }],
      tools: [lookupTool],
      stream: false,
    })

    expect(result.text).toBe('Hello.')
    expect(seenOutputSchema).toBeUndefined()
  })

  it('sends a JSON output schema for a server tool the adapter can read', async () => {
    const lookupTool = toolDefinition({
      name: 'lookup',
      description: 'Looks up a record.',
      inputSchema: z.object({ id: z.string() }),
      outputSchema: z.object({ id: z.string() }),
    }).server(() => ({ id: 'rec_1' }))

    const fake = fakeText()
    let seenOutputSchema: unknown
    fake.setResponses([
      ({ request }) => {
        seenOutputSchema = request.tools?.[0]?.outputSchema
        return { text: 'Hello.' }
      },
    ])

    await chat({
      adapter: fake,
      threadId: 'test-thread',
      messages: [{ role: 'user', content: 'Hi' }],
      tools: [lookupTool],
      stream: false,
    })

    expect(seenOutputSchema).toMatchObject({
      type: 'object',
      properties: { id: { type: 'string' } },
    })
  })

  it('still validates tool execution output at runtime when outputSchema contains z.custom()', async () => {
    const lookupTool = toolDefinition({
      name: 'lookup',
      description: 'Looks up a record.',
      inputSchema: z.object({ id: z.string() }),
      outputSchema: z.object({
        id: z.custom<`rec_${string}`>(
          (value) => typeof value === 'string' && value.startsWith('rec_'),
        ),
      }),
    }).server(({ id }) => ({ id: `rec_${id}` as const }))

    const fake = fakeText()
    fake.setResponses([
      { toolCalls: [{ name: 'lookup', input: { id: '123' } }] },
      { text: 'Found it.' },
    ])

    const result = await chat({
      adapter: fake,
      threadId: 'test-thread',
      messages: [{ role: 'user', content: 'Look up 123' }],
      tools: [lookupTool],
      stream: false,
    })

    const toolResult = result.chunks.find(
      (chunk) => chunk.type === 'TOOL_CALL_RESULT',
    )
    expect(toolResult).toEqual(
      expect.objectContaining({
        type: 'TOOL_CALL_RESULT',
        content: expect.stringContaining('"id":"rec_123"'),
      }),
    )
    expect(result.text).toBe('Found it.')
  })

  it('records output-error when z.custom() outputSchema rejects the tool result', async () => {
    const lookupTool = toolDefinition({
      name: 'lookup',
      description: 'Looks up a record.',
      inputSchema: z.object({ id: z.string() }),
      outputSchema: z.object({
        id: z.custom<`rec_${string}`>(
          (value) => typeof value === 'string' && value.startsWith('rec_'),
        ),
      }),
    }).server(() => ({ id: 'bad' as `rec_${string}` }))

    const fake = fakeText()
    fake.setResponses([
      { toolCalls: [{ name: 'lookup', input: { id: '123' } }] },
      { text: 'Found it.' },
    ])

    const result = await chat({
      adapter: fake,
      threadId: 'test-thread',
      messages: [{ role: 'user', content: 'Look up 123' }],
      tools: [lookupTool],
      stream: false,
    })

    const toolResult = result.chunks.find(
      (chunk) => chunk.type === 'TOOL_CALL_RESULT',
    )
    expect(toolResult).toEqual(
      expect.objectContaining({
        type: 'TOOL_CALL_RESULT',
        metadata: { tanstack: { state: 'output-error' } },
      }),
    )
  })

  it('still rejects when a tool inputSchema cannot be represented in JSON Schema', async () => {
    const badInputTool = toolDefinition({
      name: 'bad_input',
      description: 'Has custom input.',
      inputSchema: z.object({
        id: z.custom<string>((value) => typeof value === 'string'),
      }),
    }).server(() => ({ ok: true }))

    const fake = fakeText()
    fake.setResponses([{ text: 'Hello.' }])

    await expect(
      chat({
        adapter: fake,
        threadId: 'test-thread',
        messages: [{ role: 'user', content: 'Hi' }],
        tools: [badInputTool],
        stream: false,
      }),
    ).rejects.toThrow('Custom types cannot be represented in JSON Schema')
  })

  it('still rejects when a client tool outputSchema cannot be represented in JSON Schema', async () => {
    const clientTool = toolDefinition({
      name: 'pick_record',
      description: 'Picks a record on the client.',
      inputSchema: z.object({ prompt: z.string() }),
      outputSchema: z.object({
        id: z.custom<`rec_${string}`>(
          (value) => typeof value === 'string' && value.startsWith('rec_'),
        ),
      }),
    }).client()

    const fake = fakeText()
    fake.setResponses([{ text: 'Hello.' }])

    await expect(
      chat({
        adapter: fake,
        threadId: 'test-thread',
        messages: [{ role: 'user', content: 'Pick one' }],
        tools: [clientTool],
        stream: false,
      }),
    ).rejects.toThrow('Custom types cannot be represented in JSON Schema')
  })
})
