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
    fake.setResponses([{ text: 'Hello.' }])

    const result = await chat({
      adapter: fake,
      threadId: 'test-thread',
      messages: [{ role: 'user', content: 'Hi' }],
      tools: [lookupTool],
      stream: false,
    })

    expect(result.text).toBe('Hello.')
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

    expect(result.text).toBe('Found it.')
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
    ).rejects.toThrow(/Custom types cannot be represented in JSON Schema/)
  })

  it('emits client-tool interrupt with empty responseSchema when outputSchema contains z.custom()', async () => {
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
    fake.setResponses([
      { toolCalls: [{ name: 'pick_record', input: { prompt: 'Choose' } }] },
    ])

    const chunks = []
    for await (const chunk of chat({
      adapter: fake,
      threadId: 'test-thread',
      messages: [{ role: 'user', content: 'Pick one' }],
      tools: [clientTool],
    })) {
      chunks.push(chunk)
    }

    const finished = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(finished?.outcome).toEqual(
      expect.objectContaining({
        type: 'interrupt',
        interrupts: [
          expect.objectContaining({
            reason: 'tanstack:client_tool_execution',
            responseSchema: {},
          }),
        ],
      }),
    )
  })
})
