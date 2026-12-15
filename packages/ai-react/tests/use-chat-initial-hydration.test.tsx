import { act, render, renderHook, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useChat } from '../src/use-chat'
import { createTextChunks } from './test-utils'
import type {
  ChatHydrationResult,
  ResumableConnectConnectionAdapter,
} from '@tanstack/ai-client'
import type { UIMessage } from '../src/types'

// `initialHydration`: a route loader already loaded the server-owned thread.
const question: UIMessage = {
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', content: 'Seeded question' }],
}

function seededChat(seed: ChatHydrationResult) {
  const calls: Array<string> = []
  const connection: ResumableConnectConnectionAdapter = {
    async *connect() {},
    async *joinRun(runId) {
      calls.push(`join:${runId}`)
      yield* createTextChunks('Answer', 'a1')
    },
    hydrate: () => {
      calls.push('hydrate')
      return Promise.resolve(seed)
    },
  }
  const useSeededChat = () =>
    useChat({
      connection,
      threadId: 't1',
      persistence: true,
      initialHydration: seed,
    })
  return { calls, useSeededChat }
}

function textOf(messages: ReadonlyArray<UIMessage>) {
  return messages.map((message) =>
    message.parts.map((part) => (part.type === 'text' ? part.content : '')),
  )
}

describe('useChat initialHydration', () => {
  it('renders the seeded thread first and sends no hydrate GET on mount', async () => {
    const { calls, useSeededChat } = seededChat({
      messages: [question],
      activeRun: null,
      interrupts: null,
    })
    const renders: Array<{ isHydrating: boolean; text: Array<Array<string>> }> =
      []
    const { result } = renderHook(() => {
      const chat = useSeededChat()
      renders.push({
        isHydrating: chat.isHydrating,
        text: textOf(chat.messages),
      })
      return chat
    })

    expect(renders[0]).toEqual({
      isHydrating: false,
      text: [['Seeded question']],
    })
    await act(async () => {})
    expect(calls).toEqual([])
    expect(textOf(result.current.messages)).toEqual([['Seeded question']])
  })

  it('starts loading for an active run and rejoins that run on mount', async () => {
    const { calls, useSeededChat } = seededChat({
      messages: [question],
      activeRun: { runId: 'r1' },
      interrupts: null,
    })
    const firstLoading: Array<boolean> = []
    const { result } = renderHook(() => {
      const chat = useSeededChat()
      firstLoading.push(chat.isLoading)
      return chat
    })

    expect(firstLoading[0]).toBe(true)
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(calls).toEqual(['join:r1'])
    expect(textOf(result.current.messages)).toEqual([
      ['Seeded question'],
      ['Answer'],
    ])
  })

  it('hydrates server HTML that already shows the seeded messages', async () => {
    const { useSeededChat } = seededChat({
      messages: [question],
      activeRun: null,
      interrupts: null,
    })
    function SeededChat() {
      const chat = useSeededChat()
      return createElement('p', null, textOf(chat.messages).join(' '))
    }
    const onRecoverableError = vi.fn()
    const container = document.createElement('div')
    container.innerHTML = '<p>Seeded question</p>'
    document.body.append(container)

    render(createElement(SeededChat), {
      container,
      hydrate: true,
      onRecoverableError,
    })
    await act(async () => {})

    expect(container.textContent).toBe('Seeded question')
    expect(onRecoverableError).not.toHaveBeenCalled()
  })
})
