import { createTextAdapter } from '../src/lib/providers'
import { expect, test } from './fixtures'

const SNIPPETS_DIST = new URL(
  '../../../packages/ai-code-mode-snippets/dist/esm/index.js',
  import.meta.url,
).href

test('snippet selection reads the text of a message that also has an image', async ({
  aimockPort,
  testId,
}) => {
  const { createMemorySnippetStorage, selectRelevantSnippets } = await import(
    SNIPPETS_DIST
  )
  const storage = createMemorySnippetStorage()
  await storage.save({
    id: 'invoice_total',
    name: 'invoice_total',
    description: 'Adds up the lines of an invoice',
    code: 'return 1',
    inputSchema: {},
    outputSchema: {},
    usageHints: [],
    dependsOn: [],
    trustLevel: 'untrusted',
    stats: { executions: 0, successRate: 0 },
  })

  // The aimock fixture answers only when the prompt has the text below.
  const selected = await selectRelevantSnippets({
    ...createTextAdapter('openai', undefined, aimockPort, testId),
    threadId: testId,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'url', value: 'https://example.com/invoice.png' },
          },
          {
            type: 'text',
            content: '[snippet-selection] add up this invoice',
          },
        ],
      },
    ],
    snippetIndex: await storage.loadIndex(),
    maxSnippets: 5,
    storage,
  })

  expect(selected).toMatchObject([{ name: 'invoice_total' }])
})
