import { EventType } from '@tanstack/ai'
import {
  ChatClient,
  PunctuationStrategy,
  SmoothStrategy,
} from '@tanstack/ai-client'
import type { StreamChunk } from '@tanstack/ai'
import { expect, test } from './fixtures'

const BEFORE_TOOL = 'Let me check our inventory for you.'
const AFTER_TOOL =
  "Here's what we have in stock: the Fender Stratocaster at $1,299, Gibson Les Paul at $2,499, Taylor 814ce at $3,299, and Martin D-28 at $2,999."

test('SmoothStrategy shows the reply word by word, and tool calls do not wait', async ({
  page,
  testId,
}) => {
  await page.goto(`/smooth-text?testId=${encodeURIComponent(testId)}`)
  await page.getByTestId('send').click()
  await expect(page.getByTestId('reply')).toContainText(AFTER_TOOL)
  await expect(page.getByTestId('reply')).toContainText(BEFORE_TOOL)
  await expect(page.getByTestId('status')).toHaveText('ready')

  const screens: Array<string> = JSON.parse(
    (await page.getByTestId('screens').textContent()) ?? '[]',
  )
  const parts = screens.map((screen) => screen.split('\n'))

  // aimock cuts the text every 20 characters, in the middle of words.
  const texts = parts.flatMap((lines) => [lines[0] ?? '', lines.at(-1) ?? ''])
  for (const text of texts.filter((line) => line && !line.startsWith('<'))) {
    const full = BEFORE_TOOL.startsWith(text) ? BEFORE_TOOL : AFTER_TOOL
    expect(full.startsWith(text)).toBe(true)
    expect(text === full || text.endsWith(' ')).toBe(true)
  }
  // The tool call is on screen before the text in front of it is complete.
  expect(
    parts.some((lines) => lines.length > 1 && lines[0] !== BEFORE_TOOL),
  ).toBe(true)
})

test('PunctuationStrategy shows text before the stream ends', async () => {
  const run = { threadId: 'punctuation', runId: 'run-1' }
  const updates: Array<string> = []
  const client = new ChatClient({
    threadId: run.threadId,
    streamProcessor: { chunkStrategy: new PunctuationStrategy() },
    onMessagesChange(messages) {
      const message = messages.at(-1)
      const part = message?.parts[0]
      if (message?.role === 'assistant' && part?.type === 'text') {
        updates.push(part.content)
      }
    },
    connection: {
      async *connect(): AsyncIterable<StreamChunk> {
        yield { type: EventType.RUN_STARTED, ...run }
        for (const delta of ['Բարև', '։', ' Հաջող']) {
          yield { type: EventType.TEXT_MESSAGE_CHUNK, messageId: 'a', delta }
        }
        yield { type: EventType.RUN_FINISHED, ...run }
      },
    },
  })
  await client.sendMessage('Go')
  expect(updates).toContain('Բարև։')
  expect(updates.at(-1)).toBe('Բարև։ Հաջող')
})

test('a shorthand message finishes while the next one is still open', async () => {
  const run = { threadId: 'smooth-shorthand', runId: 'run-1' }
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const client = new ChatClient({
    threadId: run.threadId,
    streamProcessor: { chunkStrategy: new SmoothStrategy() },
    connection: {
      async *connect(): AsyncIterable<StreamChunk> {
        yield { type: EventType.RUN_STARTED, ...run }
        yield {
          type: EventType.TEXT_MESSAGE_CHUNK,
          messageId: 'a',
          delta: 'first',
        }
        yield {
          type: EventType.TEXT_MESSAGE_CHUNK,
          messageId: 'b',
          delta: 'next word',
        }
        await pending
        yield { type: EventType.RUN_FINISHED, ...run }
      },
    },
  })
  const sent = client.sendMessage('Go')
  const visible = () =>
    client
      .getSnapshot()
      .messages.slice(1)
      .flatMap((m) =>
        m.parts.flatMap((p) => (p.type === 'text' ? [p.content] : [])),
      )
  try {
    await expect.poll(visible).toEqual(['first', 'next '])
  } finally {
    finish()
    await sent
  }
  await expect.poll(visible).toEqual(['first', 'next word'])
})
