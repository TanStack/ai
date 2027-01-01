import { expect, test } from '@playwright/test'
import { chat, toolDefinition } from '@tanstack/ai'
import { fakeText } from '@tanstack/ai/testing'
import { ChatClient } from '@tanstack/ai-client'
import type { ChatPersistedState } from '@tanstack/ai-client'

for (const phase of ['before the answer', 'during resume']) {
  test(`disposal ${phase} prevents a client tool from resuming the run`, async () => {
    const adapter = fakeText()
    adapter.setResponses([{ toolCalls: [{ name: 'color', input: {} }] }])
    const tool = toolDefinition({
      name: 'color',
      description: 'Read the selected color',
    }).client()
    const threadId = 'color-picker'
    let requests = 0
    let cancels = 0
    let disposed = false
    let stored: ChatPersistedState | undefined
    const client = new ChatClient({
      threadId,
      tools: [tool],
      persistence: {
        getItem: () => undefined,
        setItem: (_key, state) => {
          stored = state
        },
        removeItem: () => {},
      },
      connection: {
        async *joinRun() {},
        async *connect(_messages, _data, _signal, context) {
          if (++requests > 1) return
          yield* chat({
            adapter,
            threadId,
            runId: context.runId,
            tools: [tool],
            messages: [{ role: 'user', content: 'Which color?' }],
          })
        },
        async cancelRun() {
          cancels++
        },
      },
      onLoadingChange(loading) {
        if (loading && requests === 1 && phase === 'during resume') {
          client.dispose()
          disposed = true
        }
      },
    })
    await client.sendMessage('Which color?')
    const [interrupt] = client.getInterruptDescriptors()
    if (!interrupt?.toolCallId) throw new Error('Missing client tool call')
    expect(interrupt.reason).toBe('tanstack:client_tool_execution')
    const pending = stored?.resume
    expect(pending?.pendingInterrupts).toHaveLength(1)
    if (phase === 'before the answer') client.dispose()
    await client.addToolResult({
      toolCallId: interrupt.toolCallId,
      tool: 'color',
      output: 'blue',
    })
    if (phase === 'during resume') expect(disposed).toBe(true)
    expect(requests).toBe(1)
    expect(cancels).toBe(0)
    expect(stored?.resume).toEqual(pending)
  })
}
