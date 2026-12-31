import { describe, expect, it } from 'vitest'
import { defineGenUIAdapter } from '@tanstack/ai'
import { ChatClient } from '../src/chat-client'
import {
  createMockConnectionAdapter,
  createTextChunks,
  createUIMessage,
} from './test-utils'
import type { ModelMessage } from '@tanstack/ai/client'
import type { ChatClientOptions, UIMessage } from '../src/types'

function activityRow(id: string, activityType: string): UIMessage {
  return {
    id,
    role: 'activity',
    parts: [{ type: 'activity', activityType, content: { surfaceId: id } }],
  }
}

const surfaceAdapter = defineGenUIAdapter({
  name: 'surface-adapter',
  client: {
    sendActivityTypes: ['surface-ui'],
    extractSurfaces: () => [],
  },
})

async function sentIds(options: Pick<ChatClientOptions, 'genUi'>) {
  const sent: Array<Array<UIMessage | ModelMessage>> = []
  const client = new ChatClient({
    threadId: 'thread-1',
    connection: createMockConnectionAdapter({
      chunks: createTextChunks('done', 'asst-1'),
      onConnect: (messages) => {
        sent.push(messages)
      },
    }),
    initialMessages: [
      createUIMessage('user-1', 'Show a form'),
      activityRow('surface-1', 'surface-ui'),
      activityRow('other-1', 'other-ui'),
    ],
    ...options,
  })
  await client.sendMessage('Change the form')
  return (sent[0] ?? []).map((m) => ('id' in m ? m.id : undefined))
}

describe('ChatClient genUi activities', () => {
  it('keeps activity rows local when no GenUI adapter asks for them', async () => {
    const ids = await sentIds({})

    expect(ids).toContain('user-1')
    expect(ids).not.toContain('surface-1')
    expect(ids).not.toContain('other-1')
  })

  it('sends the activity types that a GenUI adapter asks for, and no others', async () => {
    const ids = await sentIds({ genUi: [surfaceAdapter] })

    expect(ids).toContain('surface-1')
    expect(ids).not.toContain('other-1')
  })
})
