import { describe, expect, it } from 'vitest'
import {
  collectInlineToolNames,
  partTypeToKey,
  resolveInterruptComponent,
  selectChatInterrupts,
  selectChatUI,
} from '../src/ui'
import {
  approvalInterrupt,
  genericInterrupt,
  messageWithToolResults,
  orphanResultMessage,
  purchaseApprovalInterrupt,
  purchaseApprovalMessage,
  unboundInterrupt,
} from './ui-fixtures'

describe('selectChatUI', () => {
  it('matches results and partitions interrupts', () => {
    const selected = selectChatUI({
      messages: [messageWithToolResults],
      interrupts: [approvalInterrupt, genericInterrupt],
      inlineToolNames: ['purchaseItem'],
    })

    const parts = selected.messages[0]?.parts
    expect(parts?.map((part) => part.key)).toEqual([
      'toolCall',
      'toolResult',
      'structuredOutput',
    ])

    const call = parts?.[0]
    expect(call?.key).toBe('toolCall')
    if (call?.key === 'toolCall') {
      expect(call.result?.toolCallId).toBe(call.part.id)
      expect(call.interrupt).toBe(approvalInterrupt)
    }

    expect(selected.interrupts).toEqual([genericInterrupt])
  })

  it('uses camel-case component keys', () => {
    expect(partTypeToKey('tool-call')).toBe('toolCall')
    expect(partTypeToKey('tool-result')).toBe('toolResult')
    expect(partTypeToKey('structured-output')).toBe('structuredOutput')
    expect(partTypeToKey('ui-resource')).toBe('uiResource')
    expect(partTypeToKey('activity')).toBe('activity')
    expect(partTypeToKey('subagent')).toBe('subagent')
  })

  it('returns a fresh parts array when the message is not frozen', () => {
    const first = selectChatUI({
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'hi' }],
        },
      ],
    })
    first.messages[0]?.parts.pop()
    const second = selectChatUI({
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          parts: [{ type: 'text', content: 'hi' }],
        },
      ],
    })
    expect(second.messages[0]?.parts).toHaveLength(1)
  })

  it('keeps a frozen message selection after the caller pops the returned parts', () => {
    const message = {
      id: 'm1',
      role: 'assistant' as const,
      parts: [{ type: 'text' as const, content: 'hi' }],
    }
    Object.freeze(message.parts)
    Object.freeze(message)
    const first = selectChatUI({ messages: [message] })
    first.messages[0]?.parts.pop()
    const second = selectChatUI({ messages: [message] })
    expect(second.messages[0]?.parts).toHaveLength(1)
  })

  it('exposes activity parts on activity messages', () => {
    const selected = selectChatUI({
      messages: [
        {
          id: 'act-1',
          role: 'activity',
          parts: [
            {
              type: 'activity',
              activityType: 'SEARCH',
              content: { query: 'tanstack' },
            },
          ],
        },
      ],
    })
    expect(selected.messages[0]?.message.role).toBe('activity')
    expect(selected.messages[0]?.parts).toEqual([
      {
        key: 'activity',
        part: {
          type: 'activity',
          activityType: 'SEARCH',
          content: { query: 'tanstack' },
        },
      },
    ])
  })

  it('keeps unmatched tool-result parts', () => {
    const selected = selectChatUI({
      messages: [orphanResultMessage],
      interrupts: [],
    })
    const resultPart = selected.messages[0]?.parts[1]
    expect(resultPart?.key).toBe('toolResult')
    if (resultPart?.key === 'toolResult') {
      expect(resultPart.matched).toBe(false)
      expect(resultPart.part.toolCallId).toBe('missing-call')
    }
  })

  it('keeps orphan approvals in the interrupt list', () => {
    const selected = selectChatUI({
      messages: [messageWithToolResults],
      interrupts: [purchaseApprovalInterrupt],
      inlineToolNames: ['purchaseItem'],
    })
    expect(selected.interrupts).toEqual([purchaseApprovalInterrupt])
  })

  it('attaches list-placement approvals to the call and keeps them in the list', () => {
    const selected = selectChatUI({
      messages: [purchaseApprovalMessage],
      interrupts: [purchaseApprovalInterrupt],
      inlineToolNames: [],
    })
    const call = selected.messages[0]?.parts[0]
    expect(call?.key).toBe('toolCall')
    if (call?.key === 'toolCall') {
      expect(call.interrupt).toBe(purchaseApprovalInterrupt)
    }
    expect(selected.interrupts).toEqual([purchaseApprovalInterrupt])
  })

  it('hides inline approvals from the interrupt list when a call matches', () => {
    const selected = selectChatUI({
      messages: [purchaseApprovalMessage],
      interrupts: [purchaseApprovalInterrupt, genericInterrupt],
      inlineToolNames: ['purchaseItem'],
    })
    expect(selected.interrupts).toEqual([genericInterrupt])
  })

  it('treats mapped tools as inline unless the interrupt map puts them in the list', () => {
    expect(
      collectInlineToolNames(undefined, ['purchaseItem', 'getWeather']),
    ).toEqual(['purchaseItem', 'getWeather'])
    expect(collectInlineToolNames({}, ['purchaseItem'])).toEqual([
      'purchaseItem',
    ])
    expect(
      collectInlineToolNames({ purchaseItem: {} }, ['purchaseItem']),
    ).toEqual([])
  })

  it('preserves empty arrays', () => {
    const selected = selectChatUI({ messages: [], interrupts: [] })
    expect(selected.messages).toEqual([])
    expect(selected.interrupts).toEqual([])
  })

  it('preserves message and part order across every part key', () => {
    const selected = selectChatUI({
      messages: [
        {
          id: 'ordered',
          role: 'assistant',
          parts: [
            { type: 'thinking', content: 'hmm' },
            { type: 'text', content: 'hi' },
            {
              type: 'image',
              source: { type: 'url', value: 'https://example.com/a.png' },
            },
            {
              type: 'audio',
              source: { type: 'url', value: 'https://example.com/a.wav' },
            },
            {
              type: 'video',
              source: { type: 'url', value: 'https://example.com/a.mp4' },
            },
            {
              type: 'document',
              source: { type: 'url', value: 'https://example.com/a.pdf' },
            },
            {
              type: 'tool-call',
              id: 'call-a',
              name: 'getWeather',
              arguments: '{}',
              state: 'awaiting-input',
            },
            {
              type: 'tool-result',
              toolCallId: 'other',
              content: 'orphan',
              state: 'complete',
            },
            {
              type: 'structured-output',
              status: 'streaming',
              raw: '{',
            },
            {
              type: 'ui-resource',
              resource: {
                uri: 'ui://widget',
                mimeType: 'text/html',
                text: '<p></p>',
              },
              toolCallId: 'call-a',
              toolName: 'getWeather',
            },
          ],
        },
      ],
    })

    expect(selected.messages[0]?.parts.map((part) => part.key)).toEqual([
      'thinking',
      'text',
      'image',
      'audio',
      'video',
      'document',
      'toolCall',
      'toolResult',
      'structuredOutput',
      'uiResource',
    ])
  })

  it('keeps unbound and registered generic interrupts in the list', () => {
    const selected = selectChatUI({
      messages: [],
      interrupts: [genericInterrupt, unboundInterrupt],
    })
    expect(selected.interrupts).toEqual([genericInterrupt, unboundInterrupt])
  })
})

describe('resolveInterruptComponent', () => {
  const Plan = { id: 'plan' }
  const Fallback = { id: 'fallback' }
  const Purchase = { id: 'purchase' }
  const map = {
    tools: { purchaseItem: Purchase },
    generic: {
      choosePlan: Plan,
      fallback: Fallback,
    },
  }

  it('resolves a registered generic interrupt from generic[id]', () => {
    expect(resolveInterruptComponent(genericInterrupt, map)).toBe(Plan)
  })

  it('resolves unbound through generic.fallback', () => {
    expect(resolveInterruptComponent(unboundInterrupt, map)).toBe(Fallback)
  })

  it('resolves a tool approval from tools[name]', () => {
    expect(resolveInterruptComponent(approvalInterrupt, map)).toBe(Purchase)
  })
})

describe('selectChatInterrupts', () => {
  it('returns empty array when no interrupts exist', () => {
    expect(
      selectChatInterrupts({
        messages: [purchaseApprovalMessage],
        interrupts: [],
        inlineToolNames: ['purchaseItem'],
      }),
    ).toEqual([])
  })

  it('returns all interrupts when inlineToolNames is empty', () => {
    expect(
      selectChatInterrupts({
        messages: [purchaseApprovalMessage],
        interrupts: [purchaseApprovalInterrupt, genericInterrupt],
        inlineToolNames: [],
      }),
    ).toEqual([purchaseApprovalInterrupt, genericInterrupt])
  })

  it('keeps non-matching tool approvals and generic interrupts', () => {
    expect(
      selectChatInterrupts({
        messages: [],
        interrupts: [approvalInterrupt, genericInterrupt],
        inlineToolNames: ['otherTool'],
      }),
    ).toEqual([approvalInterrupt, genericInterrupt])
  })

  it('hides inline tool approval when the matching tool-call exists in messages', () => {
    expect(
      selectChatInterrupts({
        messages: [purchaseApprovalMessage],
        interrupts: [purchaseApprovalInterrupt, genericInterrupt],
        inlineToolNames: ['purchaseItem'],
      }),
    ).toEqual([genericInterrupt])
  })

  it('keeps inline tool approval in the list when its tool-call is missing from messages', () => {
    expect(
      selectChatInterrupts({
        messages: [messageWithToolResults],
        interrupts: [purchaseApprovalInterrupt, genericInterrupt],
        inlineToolNames: ['purchaseItem'],
      }),
    ).toEqual([purchaseApprovalInterrupt, genericInterrupt])
  })
})
