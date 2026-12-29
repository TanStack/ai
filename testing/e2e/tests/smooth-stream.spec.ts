import { test, expect } from './fixtures'

test('smoothStream sends the reply word by word and keeps the tool call in place', async ({
  request,
  testId,
}) => {
  const response = await request.post(
    `/api/smooth-stream?testId=${encodeURIComponent(testId)}`,
  )
  expect(response.ok()).toBe(true)

  const events: Array<{ type: string; delta?: string }> = (
    await response.text()
  )
    .split('\n\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice('data: '.length)))

  const toolStart = events.findIndex(({ type }) => type === 'TOOL_CALL_START')
  const textOf = (part: typeof events) =>
    part.flatMap(({ type, delta }) =>
      type === 'TEXT_MESSAGE_CONTENT' && delta ? [delta] : [],
    )
  const beforeTool = textOf(events.slice(0, toolStart))
  const afterTool = textOf(events.slice(toolStart))

  // aimock cuts the text every 20 characters, in the middle of words.
  expect(beforeTool).toEqual([
    'Let ',
    'me ',
    'check ',
    'our ',
    'inventory ',
    'for ',
    'you.',
  ])
  expect(afterTool.join('')).toBe(
    "Here's what we have in stock: the Fender Stratocaster at $1,299, Gibson Les Paul at $2,499, Taylor 814ce at $3,299, and Martin D-28 at $2,999.",
  )
  expect(afterTool).toHaveLength(25)
  expect(events.at(-1)?.type).toBe('RUN_FINISHED')
})
