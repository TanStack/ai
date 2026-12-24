import { expect, it } from 'vitest'
import {
  isReleasedVersion,
  markPrivate,
  planRetry,
} from './publish-missing-versions.mjs'

it('treats 0.0.x seeds as unpublished and 0.1.0 and above as released', () => {
  expect(isReleasedVersion('0.0.1')).toBe(false)
  expect(isReleasedVersion('0.0.0-stage')).toBe(false)
  expect(isReleasedVersion('0.1.0')).toBe(true)
  expect(isReleasedVersion('1.13.1')).toBe(true)
})

it('retries @tanstack/ai when 1.14.0 is missing and a prior release exists', () => {
  const plan = planRetry([
    {
      name: '@tanstack/ai',
      version: '1.14.0',
      versions: ['1.12.0', '1.13.0', '1.13.1'],
    },
    {
      name: '@tanstack/ai-harness',
      version: '0.8.1',
      versions: ['0.8.0'],
    },
    {
      name: '@tanstack/ai-mcp',
      version: '1.4.1',
      versions: ['1.4.0', '1.4.1'],
    },
  ])
  expect(plan.publish).toEqual(['@tanstack/ai', '@tanstack/ai-harness'])
  expect(plan.hide).toEqual([])
})

it('hides packages the release job cannot update', () => {
  const plan = planRetry([
    { name: '@tanstack/ai-a2ui', version: '0.1.0', versions: null },
    {
      name: '@tanstack/ai-isolate',
      version: '1.2.0',
      versions: ['0.0.0-stage', '0.0.0', '0.0.1'],
    },
    {
      name: '@tanstack/ai',
      version: '1.14.0',
      private: true,
      versions: ['1.13.1'],
    },
  ])
  expect(plan.publish).toEqual([])
  expect(plan.hide).toEqual(['@tanstack/ai-a2ui', '@tanstack/ai-isolate'])
})

it('inserts private after the version field', () => {
  const text =
    '{\n  "name": "@tanstack/ai-isolate",\n  "version": "1.2.0",\n  "license": "MIT"\n}\n'
  expect(markPrivate(text)).toContain('  "private": true,\n')
  expect(
    markPrivate(text.replace('"license"', '"private": true,\n  "license"')),
  ).toBe(text.replace('"license"', '"private": true,\n  "license"'))
})
