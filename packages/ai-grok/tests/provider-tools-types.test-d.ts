import { chat } from '@tanstack/ai'
import { createGrokText } from '../src/adapters/text'
import {
  grokFileSearchTool,
  grokMCPTool,
  grokWebSearchTool,
  grokXSearchTool,
} from '../src/tools'
import { grokVertexText } from '../src/vertex'

const messages = [{ role: 'user' as const, content: 'hi' }]
const tools = [
  grokWebSearchTool(),
  grokXSearchTool(),
  grokFileSearchTool({ vector_store_ids: ['collection_123'] }),
  grokMCPTool({ server_label: 'docs', server_url: 'https://example.com/mcp' }),
]

// Every xAI API chat model takes the server tools.
chat({
  threadId: 'thread-1',
  adapter: createGrokText('grok-4.7', 'k'),
  messages,
  tools,
})
chat({
  threadId: 'thread-1',
  adapter: createGrokText('grok-4.6', 'k'),
  messages,
  tools,
})
chat({
  threadId: 'thread-1',
  adapter: createGrokText('grok-4.5', 'k'),
  messages,
  tools,
})
chat({
  threadId: 'thread-1',
  adapter: createGrokText('grok-4.3', 'k'),
  messages,
  tools,
})
chat({
  threadId: 'thread-1',
  adapter: createGrokText('grok-build-0.1', 'k'),
  messages,
  tools,
})

chat({
  threadId: 'thread-1',
  adapter: grokVertexText('grok-4.3', { project: 'p' }),
  messages,
  // @ts-expect-error Grok on Vertex has no xAI server tools
  tools,
})
