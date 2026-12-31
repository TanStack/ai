import { test, expect } from './fixtures'

type Run = {
  events: Array<{ type: string; messageId?: string }>
  parts: Array<{ type: string; content?: string }>
}

/** Checks each reasoning block opens, streams and closes under its own id. */
function expectBalancedReasoning(events: Run['events']) {
  let open: string | undefined
  const opened: Array<string> = []
  for (const event of events) {
    if (event.type === 'REASONING_START') {
      expect(open).toBeUndefined()
      open = event.messageId
      opened.push(event.messageId!)
    } else if (event.type.startsWith('REASONING_')) {
      expect(event.messageId).toBe(open)
      if (event.type === 'REASONING_END') open = undefined
    }
  }
  expect(open).toBeUndefined()
  expect(new Set(opened).size).toBe(2)
}

test('interleaved delta.reasoning opens a new reasoning block after text', async ({
  request,
}) => {
  const response = await request.post('/api/gateway-interleaved-reasoning')
  expect(response.ok()).toBe(true)
  const runs = (await response.json()) as Record<'gateway' | 'compatible', Run>
  for (const run of Object.values(runs)) {
    expectBalancedReasoning(run.events)
    expect(run.parts).toEqual([
      { type: 'thinking', content: 'Plan A' },
      { type: 'text', content: 'First. ' },
      { type: 'thinking', content: 'Check B' },
      { type: 'text', content: 'Second.' },
    ])
  }
})
