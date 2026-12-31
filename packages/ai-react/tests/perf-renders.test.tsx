// @vitest-environment jsdom
import { act, render, renderHook, waitFor } from '@testing-library/react'
import { toolDefinition } from '@tanstack/ai/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useRealtimeChat, useRegisterWebMCPTools } from '../src'
import { TextPart, ThinkingPart, createChatUI } from '../src/ui'
import type { ChatUIHost, SubagentProps } from '../src/chat-ui/create-ui'
import {
  chatOptions,
  createChatResult,
} from '../../ai-client/tests/ui-fixtures'
import type { SubagentHandle } from '@tanstack/ai-client'

describe('ai-react render and effect efficiency', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(document, 'modelContext')
  })

  it('skips re-rendering historical parts, chrome, queue, interrupts, and unchanged subagents during text streaming', () => {
    let layoutRenders = 0
    let inputRenders = 0
    let textPart1Renders = 0
    let subagentCard1Renders = 0

    const subagent1: SubagentHandle = {
      id: 'sub-1',
      name: 'research',
      status: 'finished',
      messages: [
        {
          id: 'sub-msg-1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'done researching' }],
        },
      ],
      stop: () => {},
    }

    const UI = createChatUI(chatOptions, {
      components: {
        layout: ({ Messages, Input, Interrupts, Queue, Subagents }) => {
          layoutRenders++
          return (
            <div>
              <Messages />
              <Interrupts />
              <Queue />
              <Subagents />
              <Input />
            </div>
          )
        },
        message: ({ Parts }) => (
          <div>
            <Parts />
          </div>
        ),
        input: () => {
          inputRenders++
          return <input />
        },
      },
      partsComponents: {
        text: ({ part }) => {
          if (part.content === 'first message') textPart1Renders++
          return <p>{part.content}</p>
        },
      },
      toolsComponents: {
        getWeather: () => null,
        purchaseItem: () => null,
      },
      interruptsComponents: {
        generic: {
          choosePlan: () => null,
        },
      },
      subagentsComponents: {
        research: ({ Parts }: SubagentProps<typeof chatOptions>) => {
          subagentCard1Renders++
          return <Parts />
        },
      },
    })

    const initialHost = createChatResult({
      messages: [
        {
          id: 'msg-1',
          role: 'user',
          parts: [{ type: 'text', content: 'first message' }],
        },
        {
          id: 'msg-2',
          role: 'assistant',
          parts: [{ type: 'subagent', subagent: subagent1 }],
        },
        {
          id: 'msg-3',
          role: 'assistant',
          parts: [{ type: 'text', content: 'token 1' }],
        },
      ],
      subagents: [subagent1],
    }) as unknown as ChatUIHost<typeof chatOptions>

    const { rerender } = render(<UI.Chat chat={initialHost} />)
    expect(layoutRenders).toBe(1)
    expect(inputRenders).toBe(1)
    expect(textPart1Renders).toBe(1)
    // Mounted once inline (msg-2) and once in <Subagents /> list
    expect(subagentCard1Renders).toBe(2)

    const nextHost = {
      ...initialHost,
      messages: [
        initialHost.messages[0]!,
        initialHost.messages[1]!,
        {
          id: 'msg-3',
          role: 'assistant' as const,
          parts: [{ type: 'text' as const, content: 'token 1 token 2' }],
        },
      ],
    } as unknown as ChatUIHost<typeof chatOptions>

    rerender(<UI.Chat chat={nextHost} />)

    expect(layoutRenders).toBe(1)
    expect(inputRenders).toBe(1)
    expect(textPart1Renders).toBe(1)
    expect(subagentCard1Renders).toBe(2)
  })

  it('memoizes standalone TextPart across parent re-renders with unchanged content', () => {
    const ext = { name: 'ext' }
    let parentRenders = 0
    function List({ live }: { live: string }) {
      parentRenders++
      return (
        <div>
          <TextPart content="historical **markdown**" />
          <span>{live}</span>
        </div>
      )
    }
    void ext
    const { rerender, getByText } = render(<List live="a" />)
    rerender(<List live="ab" />)
    expect(parentRenders).toBe(2)
    expect(getByText('markdown').tagName).toBe('STRONG')
  })

  it('mounts ThinkingPart collapsed on the first render when isComplete is true', () => {
    const { container } = render(
      <ThinkingPart content="hidden thought" isComplete />,
    )
    expect(container.textContent).not.toContain('hidden thought')
  })

  it('does not re-register WebMCP tools on unrelated re-renders with inline arrays/callbacks', async () => {
    const registerTool = vi.fn(
      async (_tool, options: { signal: AbortSignal }) => {
        options.signal.addEventListener('abort', () => {})
      },
    )
    Object.defineProperty(document, 'modelContext', {
      configurable: true,
      value: { registerTool },
    })

    const tool = toolDefinition({
      name: 'ping',
      description: 'Ping',
    }).client(async () => ({ ok: true }))

    const { rerender } = renderHook(
      ({ count }: { count: number }) => {
        void count
        useRegisterWebMCPTools([tool], {
          toolOptions: { ping: { title: 'Ping' } },
          onError: () => {},
        })
      },
      { initialProps: { count: 0 } },
    )

    await waitFor(() => expect(registerTool).toHaveBeenCalledTimes(1))
    rerender({ count: 1 })
    rerender({ count: 2 })
    expect(registerTool).toHaveBeenCalledTimes(1)
  })

  it('skips the rAF audio-level loop in useRealtimeChat when inputLevel/outputLevel are unused', async () => {
    const rafSpy = vi
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation(() => 1)
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {})

    let statusHandler:
      | ((payload: { status: 'idle' | 'connected' }) => void)
      | null = null
    const adapter = {
      name: 'mock-realtime',
      connect: vi.fn(async () => ({
        on: (event: string, cb: (payload: any) => void) => {
          if (event === 'status_change') statusHandler = cb
          return () => {}
        },
        disconnect: vi.fn(async () => {}),
        updateSession: vi.fn(),
        sendText: vi.fn(),
        sendImage: vi.fn(),
        startAudioCapture: vi.fn(),
        stopAudioCapture: vi.fn(),
        interrupt: vi.fn(),
        inputAnalyser: null,
        outputAnalyser: null,
      })),
    }

    const { result } = renderHook(() =>
      useRealtimeChat({
        adapter: adapter as never,
        getToken: async () => ({
          token: 'tok',
          expiresAt: Date.now() + 60_000,
          provider: 'openai',
          config: {},
        }),
      }),
    )

    await act(async () => {
      await result.current.connect()
      statusHandler?.({ status: 'connected' })
    })

    // Neither inputLevel nor outputLevel was accessed, so rAF was never started.
    expect(rafSpy).not.toHaveBeenCalled()

    await act(async () => {
      await result.current.disconnect().catch(() => {})
    })
  })
})
