import { describe, it, expect } from 'vitest'
import {
  isApprovalReply,
  isContentPart,
  isDenialReply,
  isContentPartArray,
  normalizeToolResult,
} from '../src/utilities/tool-result'
import type { ContentPart } from '../src/types'

const image: ContentPart = {
  type: 'image',
  source: { type: 'url', value: 'https://example.com/a.png' },
}
const text: ContentPart = { type: 'text', content: 'hello' }

describe('isContentPart', () => {
  it('accepts valid text and media parts', () => {
    expect(isContentPart(text)).toBe(true)
    expect(isContentPart(image)).toBe(true)
    expect(
      isContentPart({
        type: 'image',
        source: { type: 'data', value: 'AAAA', mimeType: 'image/png' },
      }),
    ).toBe(true)
  })

  it('rejects non-parts', () => {
    expect(isContentPart(null)).toBe(false)
    expect(isContentPart('hi')).toBe(false)
    expect(isContentPart({ type: 'text' })).toBe(false)
    expect(isContentPart({ type: 'image' })).toBe(false)
    expect(isContentPart({ type: 'image', source: {} })).toBe(false)
    expect(isContentPart({ type: 'bogus', content: 'x' })).toBe(false)
  })
})

describe('isContentPartArray', () => {
  it('accepts a non-empty array of valid parts', () => {
    expect(isContentPartArray([text, image])).toBe(true)
    expect(isContentPartArray([text])).toBe(true)
  })

  it('rejects empty / mixed / non-arrays', () => {
    expect(isContentPartArray([])).toBe(false)
    expect(isContentPartArray([text, { foo: 1 }])).toBe(false)
    expect(isContentPartArray([1, 2, 3])).toBe(false)
    expect(isContentPartArray('hello')).toBe(false)
    expect(isContentPartArray({ type: 'text', content: 'x' })).toBe(false)
  })
})

describe('normalizeToolResult', () => {
  it('passes strings through unchanged', () => {
    expect(normalizeToolResult('done')).toBe('done')
  })

  it('passes content-part arrays through unchanged', () => {
    const arr = [text, image]
    expect(normalizeToolResult(arr)).toBe(arr)
  })

  it('stringifies everything else', () => {
    expect(normalizeToolResult({ ok: true })).toBe('{"ok":true}')
    expect(normalizeToolResult([1, 2, 3])).toBe('[1,2,3]')
    expect(normalizeToolResult([])).toBe('[]')
  })
})

describe('isApprovalReply', () => {
  const reply =
    '{"approved":true,"pendingExecution":true,"message":"User approved this action"}'

  it.each([
    {
      name: 'a row with the approval mark',
      content: '{}',
      metadata: { tanstack: { toolResultKind: 'approval' } },
      expected: true,
    },
    {
      name: 'an unmarked row stored before the mark, with the exact reply',
      content: reply,
      metadata: undefined,
      expected: true,
    },
    {
      name: 'a text-marked row whose string is the exact reply',
      content: reply,
      metadata: { tanstack: { toolResultKind: 'text' } },
      expected: false,
    },
    {
      name: 'a tool value with pendingExecution',
      content: '{"pendingExecution":true,"approved":true}',
      metadata: undefined,
      expected: false,
    },
  ])('$name: $expected', ({ content, metadata, expected }) => {
    expect(isApprovalReply({ content, metadata })).toBe(expected)
  })
})

describe('isDenialReply', () => {
  const denied = { tanstack: { toolResultOutcome: 'denied' } }

  it.each([
    {
      name: 'the reply the approval flow writes for a denial',
      error: undefined,
      metadata: denied,
      expected: true,
    },
    {
      name: 'the denied result a run wrote, with its error text',
      error: 'User declined tool execution',
      metadata: denied,
      expected: false,
    },
    {
      name: 'a cancelled result',
      error: undefined,
      metadata: { tanstack: { toolResultOutcome: 'cancelled' } },
      expected: false,
    },
  ])('$name: $expected', ({ error, metadata, expected }) => {
    expect(isDenialReply({ error, metadata })).toBe(expected)
  })
})
