import { expect, test } from '@playwright/test'
import { ChatClient } from '@tanstack/ai-client'
import { translateThreadEvents } from '@tanstack/ai-codex'
import type { CodexThreadEvent } from '@tanstack/ai-codex'

async function* reply(text: string): AsyncIterable<CodexThreadEvent> {
  yield { type: 'turn.started' }
  yield {
    type: 'item.completed',
    item: { id: 'item_0', type: 'agent_message', text },
  }
  yield { type: 'turn.completed' }
}

test('Codex keeps both replies when two turns reuse item_0', async () => {
  const threadId = 'codex-replies'
  let turn = 0
  const client = new ChatClient({
    threadId,
    connection: {
      async *joinRun() {},
      connect(_messages, _data, _signal, { runId }) {
        return translateThreadEvents(reply(++turn === 1 ? 'Paris' : 'Rome'), {
          model: 'gpt-5.5-codex',
          threadId,
          runId,
          genId: () => crypto.randomUUID(),
        })
      },
    },
  })
  await client.sendMessage('Capital of France?')
  await client.sendMessage('Capital of Italy?')
  expect(client.getMessages()).toMatchObject([
    { role: 'user', parts: [{ content: 'Capital of France?' }] },
    { role: 'assistant', parts: [{ content: 'Paris' }] },
    { role: 'user', parts: [{ content: 'Capital of Italy?' }] },
    { role: 'assistant', parts: [{ content: 'Rome' }] },
  ])
})
