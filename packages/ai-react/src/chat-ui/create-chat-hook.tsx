import { useMemo, useRef } from 'react'
import type { ComponentType } from 'react'
import type { InferredClientContext } from '@tanstack/ai-client'
import type {
  ChatUIActivitiesOf,
  ChatUIInterruptsOf,
  ChatUISchemaOf,
  ChatUIToolsOf,
} from '@tanstack/ai-client/ui'
import { useChat as useUnboundChat } from '../use-chat'
import type { UseChatOptions } from '../types'
import { createChatUI } from './create-ui'
import type { ChatUIFactoryConfig, ChatUIHost, InputProps } from './create-ui'

type HeadlessOptions<TOptions> = UseChatOptions<
  ChatUIToolsOf<TOptions>,
  ChatUISchemaOf<TOptions>,
  InferredClientContext<ChatUIToolsOf<TOptions>>,
  ChatUIInterruptsOf<TOptions>,
  undefined,
  ChatUIActivitiesOf<TOptions>
>

type ChatInstanceOverrides<TOptions> = {
  threadId: string
  live?: boolean
  forwardedProps?: Record<string, any>
  initialMessages?: HeadlessOptions<TOptions>['initialMessages']
}

/**
 * Bind chat options and UI widgets once at module scope.
 *
 * This matches Form `createFormHook` and Table `createTableHook`. The
 * returned `useAppChat` creates a chat instance. `chat.AppChat` renders it.
 * `useChatContext` reads that instance. Part and interrupt widgets take
 * `part` / `interrupt` as props. Do not read those from context.
 *
 * Pass `threadId` and other instance overrides into `useAppChat()`.
 *
 * @example
 * ```tsx
 * const { useAppChat, useChatContext } = createChatHook({
 *   options: chatOptions,
 *   components: { layout: ChatLayout, message: ChatMessage },
 *   partsComponents: { fallback: FallbackPart },
 *   toolsComponents: { getWeather: WeatherTool, purchaseItem: PurchaseTool },
 *   interruptsComponents: { generic: { choosePlan: ChoosePlan } },
 *   activitiesComponents: { 'sandbox.status': SandboxCard },
 * })
 *
 * function Support() {
 *   const chat = useAppChat({ threadId: 'support-1' })
 *   return <chat.AppChat />
 * }
 * ```
 */
export function createChatHook<
  const TOptions,
  TInput extends ComponentType<any> | undefined =
    | ComponentType<InputProps<NoInfer<TOptions>>>
    | undefined,
>({
  options,
  ...chatComponents
}: {
  options: TOptions
} & ChatUIFactoryConfig<NoInfer<TOptions>, TInput>) {
  const ui = createChatUI(
    options,
    chatComponents as ChatUIFactoryConfig<NoInfer<TOptions>, TInput>,
  )

  function useAppChat(
    overrides: ChatInstanceOverrides<TOptions>,
  ): ChatUIHost<TOptions> & { AppChat: ComponentType } {
    const chat = useUnboundChat({
      ...(options as HeadlessOptions<TOptions>),
      ...overrides,
    }) as ChatUIHost<TOptions>

    // `useChat` returns a fresh object on every render. The mixed Chat
    // component must stay stable, or React remounts the tree on each
    // update. Read the current instance from a ref.
    const chatRef = useRef(chat)
    chatRef.current = chat

    const AppChat = useMemo(() => {
      function AppChatImpl() {
        return <ui.Chat chat={chatRef.current} />
      }
      return AppChatImpl
    }, [])

    return useMemo<
      ChatUIHost<TOptions> & {
        AppChat: ComponentType
      }
    >(
      () =>
        ({ ...chat, AppChat }) as ChatUIHost<TOptions> & {
          AppChat: ComponentType
        },
      [chat, AppChat],
    )
  }

  return {
    useAppChat,
    useChatContext: ui.useChatContext,
  }
}
