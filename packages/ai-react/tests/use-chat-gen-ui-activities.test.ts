import { describe, expect, it } from 'vitest'
import { act } from '@testing-library/react'
import { defineGenUIAdapter } from '@tanstack/ai'
import {
  createMockConnectionAdapter,
  createTextChunks,
  renderUseChat,
} from './test-utils'
import type { ModelMessage } from '@tanstack/ai'
import type { UIMessage } from '../src/types'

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

describe('useChat genUi activities', () => {
  it('sends the activity types that a GenUI adapter asks for', async () => {
    const sent: Array<Array<UIMessage | ModelMessage>> = []
    const { result } = renderUseChat({
      threadId: 'thread-1',
      connection: createMockConnectionAdapter({
        chunks: createTextChunks('done', 'asst-1'),
        onConnect: (messages) => {
          sent.push(messages)
        },
      }),
      initialMessages: [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'text', content: 'Show a form' }],
        },
        activityRow('surface-1', 'surface-ui'),
        activityRow('other-1', 'other-ui'),
      ],
      genUi: [surfaceAdapter],
    })

    await act(async () => {
      await result.current.sendMessage('Change the form')
    })

    const ids = (sent[0] ?? []).map((m) => ('id' in m ? m.id : undefined))
    expect(ids).toContain('surface-1')
    expect(ids).not.toContain('other-1')
  })
})
