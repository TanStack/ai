import { describe, expect, it } from 'vitest'
import { getLogRecords, toolDefinition } from '@tanstack/ai'
import { memoryLogStore, memoryPersistence } from '@tanstack/ai-persistence'
import { createHarnessHost, defineHarness } from '../src'
import { compaction, mockAdapter, text, toolCall } from './helpers'
import type { ChatMiddleware, ModelMessage } from '@tanstack/ai'

// Like `summarizeOldest` of @tanstack/ai-compaction: the summary has no id.
const SUMMARY: ModelMessage = { role: 'user', content: 'SUMMARY' }

/**
 * Like a durable `withCompaction`: at the model call after the `lookup`
 * result, write a `tanstack.compaction` record that keeps the messages from
 * `q2` on.
 */
const compactAfterLookup: ChatMiddleware = {
  name: 'test:compact',
  onConfig: async (ctx, config) => {
    if (ctx.phase !== 'beforeModel') return
    if (config.messages.at(-1)?.role !== 'tool') return
    if (
      config.messages[0] === undefined ||
      config.messages[0].content === SUMMARY.content
    ) {
      return
    }
    const from = config.messages.findIndex(
      (message) => message.content === 'q2',
    )
    await getLogRecords(ctx).append([
      { type: 'tanstack.compaction', head: [SUMMARY], from },
    ])
  },
}

async function run(secondTool: 'deploy' | 'lookup') {
  const { adapter } = mockAdapter([
    () => text('a1'),
    () => toolCall('lookup', {}, 'call-1'),
    () => toolCall(secondTool, {}, 'call-2'),
    () => text('a2'),
  ])
  const host = createHarnessHost({
    persistence: {
      stores: {
        log: memoryLogStore(),
        metadata: memoryPersistence().stores.metadata,
      },
    },
  })
  const session = await host.open(
    defineHarness({
      name: 'test/compaction-approval',
      adapter,
      tools: [
        toolDefinition({ name: 'lookup', description: 'Look up' }).server(
          async () => 'found',
        ),
        toolDefinition({
          name: 'deploy',
          description: 'Deploy',
          needsApproval: true,
        }).server(async () => 'deployed'),
      ],
      middleware: [compactAfterLookup],
      durability: { addRecordsToModelContext: compaction },
    }),
    { threadId: 't1' },
  )
  await session.send('q1')
  const turn = await session.send('q2')
  const transcript = await session.transcript()
  await host.close()
  return { turn, transcript }
}

const contents = (messages: ReadonlyArray<ModelMessage>) =>
  messages.map((message) =>
    message.toolCalls ? message.toolCalls[0]?.id : message.content,
  )

describe('transcript after a compaction', () => {
  it('keeps every message when the turn ends normally (control)', async () => {
    const { transcript } = await run('lookup')
    expect(contents(transcript)).toEqual([
      'q1',
      'a1',
      'q2',
      'call-1',
      'found',
      'call-2',
      'found',
      'a2',
    ])
  })

  it('keeps every message when the turn then stops for a tool approval', async () => {
    const { turn, transcript } = await run('deploy')
    expect(turn.interrupts).toHaveLength(1)
    expect(contents(transcript)).toEqual([
      'q1',
      'a1',
      'q2',
      'call-1',
      'found',
      'call-2',
    ])
  })
})
