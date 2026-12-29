import type { ToolResultPart } from '@tanstack/ai-client'
import type { ComponentProps, ComponentType } from 'react'
import { expectTypeOf, it } from 'vitest'
import { defineActivityType } from '@tanstack/ai'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { createChatHook } from '../../src/chat-ui/create-chat-hook'
import { createChatUI } from '../../src/chat-ui/create-ui'
import { useChat } from '../../src/use-chat'
import type {
  ChatUIHost,
  LayoutProps,
  MessageProps,
  InterruptProps,
  PartProps,
  QueueProps,
  SubagentPartsProps,
  SubagentProps,
  ToolProps,
} from '../../src/chat-ui/create-ui'
import type { ActivityProps } from '../../src/ui'
import {
  chatOptions,
  subagentChatOptions,
} from '../../../ai-client/tests/ui-fixtures'

it('types tool and interrupt component props from chatOptions', () => {
  type TextPartProps = PartProps<typeof chatOptions, 'text'>
  expectTypeOf<TextPartProps['part']['type']>().toEqualTypeOf<'text'>()
  expectTypeOf<TextPartProps['part']['content']>().toEqualTypeOf<string>()

  type WeatherToolProps = ToolProps<typeof chatOptions, 'getWeather'>
  expectTypeOf<WeatherToolProps['part']['input']>().toEqualTypeOf<
    { city: string } | undefined
  >()

  type PurchaseToolProps = ToolProps<typeof chatOptions, 'purchaseItem'>
  expectTypeOf<PurchaseToolProps['interrupt']>().toMatchTypeOf<
    { kind: 'tool-approval'; toolName: 'purchaseItem' } | undefined
  >()
  expectTypeOf<
    NonNullable<PurchaseToolProps['interrupt']>['originalArgs']
  >().toEqualTypeOf<{ item: string }>()

  type PurchaseInterruptProps = InterruptProps<
    typeof chatOptions,
    'purchaseItem'
  >
  expectTypeOf<
    PurchaseInterruptProps['interrupt']['kind']
  >().toEqualTypeOf<'tool-approval'>()
  expectTypeOf<
    PurchaseInterruptProps['interrupt']['toolName']
  >().toEqualTypeOf<'purchaseItem'>()
  expectTypeOf<
    PurchaseInterruptProps['interrupt']['originalArgs']
  >().toEqualTypeOf<{
    item: string
  }>()

  type ChoosePlanProps = InterruptProps<typeof chatOptions, 'choosePlan'>
  expectTypeOf<ChoosePlanProps['interrupt']['payload']>().toEqualTypeOf<
    { title: string } | undefined
  >()

  const { useAppChat, useChatContext } = createChatHook({
    options: chatOptions,
    components: {
      layout: ({ Messages }) => {
        expectTypeOf(useChatContext()).toEqualTypeOf<
          ChatUIHost<typeof chatOptions>
        >()
        return <Messages />
      },
      message: ({ Parts }) => <Parts />,
    },
    partsComponents: {
      fallback: () => null,
      toolCall: ({ part }) => {
        expectTypeOf(part.name).toEqualTypeOf<'getWeather' | 'purchaseItem'>()
        if (part.name === 'getWeather') {
          expectTypeOf(part.input).toEqualTypeOf<{ city: string } | undefined>()
        }
        return null
      },
      unknownTool: ({ part, result }) => {
        expectTypeOf(part.name).toEqualTypeOf<string>()
        expectTypeOf(result).toEqualTypeOf<ToolResultPart | undefined>()
        return null
      },
    },
    toolsComponents: {
      getWeather: () => null,
      purchaseItem: () => null,
    },
    interruptsComponents: {
      generic: {
        choosePlan: () => null,
        fallback: () => null,
      },
    },
  })
  expectTypeOf(useAppChat).not.toBeAny()
  expectTypeOf(useChatContext).toBeFunction()

  const checkBoundHook = () => {
    const chat = useAppChat({ threadId: 'thread-1' })
    expectTypeOf(chat).toMatchTypeOf<ChatUIHost<typeof chatOptions>>()
    expectTypeOf(chat.sendMessage).toBeFunction()
    expectTypeOf(chat.AppChat).not.toBeAny()
    expectTypeOf<ComponentProps<typeof chat.AppChat>>().not.toHaveProperty(
      'chat',
    )

    const message = chat.messages[0]
    if (message?.role === 'assistant') {
      for (const part of message.parts) {
        if (part.type === 'tool-call') {
          expectTypeOf(part.name).toEqualTypeOf<'getWeather' | 'purchaseItem'>()
        }
      }
    }
  }
  void checkBoundHook

  createChatHook({
    options: chatOptions,
    components: {
      layout: () => null,
      message: () => null,
    },
    partsComponents: { fallback: () => null },
    // @ts-expect-error Every configured tool needs a component.
    toolsComponents: {
      getWeather: () => null,
    },
    interruptsComponents: {
      generic: {
        choosePlan: () => null,
      },
    },
  })

  const UI = createChatUI(chatOptions, {
    components: {
      layout: ({ Messages }) => {
        expectTypeOf(UI.useChatContext()).toEqualTypeOf<
          ChatUIHost<typeof chatOptions>
        >()
        expectTypeOf(UI.useChatContext().sendMessage).toBeFunction()
        expectTypeOf(UI.useChatContext().queue).toExtend<
          ReadonlyArray<unknown>
        >()
        expectTypeOf<LayoutProps<typeof chatOptions>['Queue']>().not.toBeAny()
        return <Messages />
      },
      queue: ({ item }: QueueProps<typeof chatOptions>) => {
        expectTypeOf(item.id).toEqualTypeOf<string>()
        expectTypeOf(item.cancelQueued).toBeFunction()
        return null
      },
      message: ({ Parts }) => <Parts />,
      input: () => null,
    },
    partsComponents: {
      text: ({ part }) => {
        expectTypeOf(part.type).toEqualTypeOf<'text'>()
        expectTypeOf(part.content).toEqualTypeOf<string>()
        return null
      },
      structuredOutput: ({ part }) => {
        expectTypeOf(part.type).toEqualTypeOf<'structured-output'>()
        expectTypeOf(part.data).toEqualTypeOf<{ answer: string } | undefined>()
        return null
      },
      fallback: ({ part }) => {
        expectTypeOf(part.type).toBeString()
        return null
      },
    },
    toolsComponents: {
      getWeather: ({ part, result }) => {
        expectTypeOf(part.input).toEqualTypeOf<{ city: string } | undefined>()
        expectTypeOf(part.output).toEqualTypeOf<
          { temperature: number } | undefined
        >()
        expectTypeOf(result?.toolCallId).toEqualTypeOf<string | undefined>()
        return null
      },
      purchaseItem: () => null,
      // @ts-expect-error This tool is not in chatOptions.
      unknownTool: () => null,
    },
    interruptsComponents: {
      generic: {
        choosePlan: ({ interrupt }) => {
          interrupt.resolveInterrupt('approved')
          // @ts-expect-error The response schema accepts a string.
          interrupt.resolveInterrupt(42)
          return null
        },
        // @ts-expect-error This interrupt is not in chatOptions.
        unknownInterrupt: () => null,
        fallback: () => null,
      },
    },
  })

  // This config registers an `input`, so its exact type flows onto the kit.
  expectTypeOf(UI.Input).toEqualTypeOf<(() => null) | undefined>()

  createChatUI(chatOptions, {
    components: {
      layout: () => null,
      message: () => null,
    },
    partsComponents: { fallback: () => null },
    // @ts-expect-error Every configured tool needs a component.
    toolsComponents: {
      getWeather: () => null,
    },
    interruptsComponents: {
      generic: {
        choosePlan: () => null,
      },
    },
  })

  createChatUI(chatOptions, {
    components: {
      layout: () => null,
      message: () => null,
    },
    partsComponents: { fallback: () => null },
    toolsComponents: {
      getWeather: () => null,
      purchaseItem: () => null,
    },
    interruptsComponents: {
      // @ts-expect-error Every registered interrupt id needs a component.
      generic: {
        fallback: () => null,
      },
    },
  })

  const Untyped = createChatUI(
    {},
    {
      components: {
        layout: () => null,
        message: () => null,
      },
      partsComponents: { fallback: () => null },
    },
  )
  expectTypeOf(Untyped.Chat).toBeFunction()
})

it('exposes `Input` on layout props only when an input component is registered', () => {
  const rest = {
    partsComponents: { fallback: () => null },
    toolsComponents: { getWeather: () => null, purchaseItem: () => null },
    interruptsComponents: {
      generic: { choosePlan: () => null, fallback: () => null },
    },
  } as const
  const message = ({ Parts }: MessageProps<typeof chatOptions>) => <Parts />

  createChatUI(chatOptions, {
    ...rest,
    components: {
      message,
      input: () => <textarea />,
      layout: ({ Messages, Input }) => (
        <>
          <Messages />
          <Input />
        </>
      ),
    },
  })

  createChatUI(chatOptions, {
    ...rest,
    components: {
      message,
      // @ts-expect-error `Input` is absent when no input component is registered
      layout: ({ Input }) => <Input />,
    },
  })

  // Nesting `layout` and `input` under `components` makes the inference
  // order-independent: `input` declared after `layout`, as a `function`
  // expression, still registers. Flattening this back would regress it.
  createChatUI(chatOptions, {
    ...rest,
    components: {
      message,
      layout: ({ Messages, Input }) => {
        return (
          <>
            <Messages />
            <Input />
          </>
        )
      },
      input: function ChatComposer() {
        return <textarea />
      },
    },
  })
})

it('applies the same conditional `Input` rule to createChatHook', () => {
  const rest = {
    partsComponents: { fallback: () => null },
    toolsComponents: { getWeather: () => null, purchaseItem: () => null },
    interruptsComponents: {
      generic: { choosePlan: () => null, fallback: () => null },
    },
  } as const
  const message = ({ Parts }: MessageProps<typeof chatOptions>) => <Parts />

  createChatHook({
    options: chatOptions,
    ...rest,
    components: {
      message,
      input: () => <textarea />,
      layout: ({ Messages, Input }) => (
        <>
          <Messages />
          <Input />
        </>
      ),
    },
  })

  createChatHook({
    options: chatOptions,
    ...rest,
    components: {
      message,
      // @ts-expect-error `Input` is absent when no input component is registered
      layout: ({ Input }) => <Input />,
    },
  })
})

it('types a card from its agent tools and interrupts', () => {
  type ResearcherProps = SubagentProps<typeof subagentChatOptions, 'researcher'>
  expectTypeOf<
    ResearcherProps['subagent']['name']
  >().toEqualTypeOf<'researcher'>()
  expectTypeOf<ResearcherProps['Parts']>().toEqualTypeOf<
    ComponentType<SubagentPartsProps<typeof subagentChatOptions, 'researcher'>>
  >()

  // The child's messages use that agent's tools.
  type ChildPart =
    ResearcherProps['subagent']['messages'][number]['parts'][number]
  expectTypeOf<
    Extract<ChildPart, { type: 'tool-call' }>['name']
  >().toEqualTypeOf<'lookupFacts'>()

  type ResearcherWidgets = SubagentPartsProps<
    typeof subagentChatOptions,
    'researcher'
  >
  const researcherTools: ResearcherWidgets['toolsComponents'] = {
    lookupFacts: ({ part }) => {
      expectTypeOf(part.input).toEqualTypeOf<{ topic: string } | undefined>()
      expectTypeOf(part.output).toEqualTypeOf<
        { facts: Array<string> } | undefined
      >()
      return null
    },
    // @ts-expect-error The researcher has no such tool.
    deleteDraft: () => null,
  }
  void researcherTools

  type WriterWidgets = SubagentPartsProps<typeof subagentChatOptions, 'writer'>
  const writerTools: WriterWidgets['toolsComponents'] = {
    deleteDraft: ({ interrupt }) => {
      expectTypeOf<
        NonNullable<typeof interrupt>['originalArgs']
      >().toEqualTypeOf<{
        id: string
      }>()
      return null
    },
  }
  void writerTools

  // The root interrupt widgets know the child approval and interrupt.
  type DeleteApproval = InterruptProps<
    typeof subagentChatOptions,
    'deleteDraft'
  >
  expectTypeOf<DeleteApproval['interrupt']['originalArgs']>().toEqualTypeOf<{
    id: string
  }>()
  type ToneProps = InterruptProps<typeof subagentChatOptions, 'pickTone'>
  expectTypeOf<ToneProps['interrupt']['payload']>().toEqualTypeOf<
    { options: Array<string> } | undefined
  >()
})

it('requires a component for every named subagent', () => {
  type ResearcherProps = SubagentProps<typeof subagentChatOptions, 'researcher'>

  createChatHook({
    options: subagentChatOptions,
    components: {
      layout: ({ Messages, Subagents }) => (
        <>
          <Messages />
          <Subagents />
        </>
      ),
      message: () => null,
    },
    partsComponents: { fallback: () => null },
    toolsComponents: { getWeather: () => null, purchaseItem: () => null },
    interruptsComponents: {
      generic: {
        choosePlan: () => null,
        pickTone: () => null,
        fallback: () => null,
      },
    },
    // @ts-expect-error Every configured subagent needs a component.
    subagentsComponents: {
      researcher: () => null,
    },
  })

  createChatHook({
    options: subagentChatOptions,
    components: {
      layout: () => null,
      message: () => null,
    },
    partsComponents: { fallback: () => null },
    toolsComponents: { getWeather: () => null, purchaseItem: () => null },
    interruptsComponents: {
      generic: {
        choosePlan: () => null,
        pickTone: () => null,
        fallback: () => null,
      },
    },
    subagentsComponents: {
      researcher: ({ subagent, Parts }: ResearcherProps) => {
        expectTypeOf(subagent.name).toEqualTypeOf<'researcher'>()
        return <Parts />
      },
      writer: () => null,
      // @ts-expect-error This subagent is not in chatOptions.
      spy: () => null,
    },
  })
})

const progressSchema: StandardSchemaV1<{ step: number; total: number }> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: () => ({ value: { step: 0, total: 0 } }),
  },
}
const activityChatOptions = {
  ...chatOptions,
  activities: [
    defineActivityType({
      activityType: 'deploy.progress',
      contentSchema: progressSchema,
    }),
  ],
}

const activityWidgets = {
  components: { layout: () => null, message: () => null },
  partsComponents: { fallback: () => null },
  toolsComponents: { getWeather: () => null, purchaseItem: () => null },
  interruptsComponents: { generic: { choosePlan: () => null } },
}

it('types activity components and messages from `activities`', () => {
  const UI = createChatUI(activityChatOptions, {
    ...activityWidgets,
    activitiesComponents: {
      'sandbox.status': ({ part }) => {
        expectTypeOf(part.content.status).toEqualTypeOf<
          'starting' | 'ready' | 'failed'
        >()
        return null
      },
      'deploy.progress': ({ part }) => {
        expectTypeOf(part.content).toEqualTypeOf<{
          step: number
          total: number
        }>()
        return null
      },
      // @ts-expect-error This activity type is not in the options.
      'build.log': () => null,
    },
  })

  const { useAppChat } = createChatHook({
    options: activityChatOptions,
    ...activityWidgets,
  })
  const checkHooks = () => {
    const bound = useAppChat({ threadId: 'thread-1' })
    const part = bound.messages[0]?.parts[0]
    if (part?.type === 'activity' && part.activityType === 'deploy.progress') {
      expectTypeOf(part.content.step).toEqualTypeOf<number>()
    }
    // A chat from `useChat` with the same options fits the kit.
    const chat = useChat({ ...activityChatOptions, threadId: 'thread-1' })
    return <UI.Chat chat={chat} />
  }
  void checkHooks
})

it('types the activity parts of a message component', () => {
  createChatUI(chatOptions, {
    ...activityWidgets,
    components: {
      layout: () => null,
      message: ({ message }) => {
        const part = message.parts[0]
        if (
          part?.type === 'activity' &&
          part.activityType === 'sandbox.status'
        ) {
          expectTypeOf(part.content.status).toEqualTypeOf<
            'starting' | 'ready' | 'failed'
          >()
        }
        return null
      },
    },
  })
})

// A component in its own scope, as in its own file.
function SandboxCard({
  part,
}: ActivityProps<typeof activityChatOptions, 'sandbox.status'>) {
  expectTypeOf(part.content.status).toEqualTypeOf<
    'starting' | 'ready' | 'failed'
  >()
  return null
}

it('takes an activity component typed with ActivityProps', () => {
  createChatUI(activityChatOptions, {
    ...activityWidgets,
    activitiesComponents: { 'sandbox.status': SandboxCard },
  })
})
