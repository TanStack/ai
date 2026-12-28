---
title: Claude-Mem
id: claude-mem-adapter
order: 3
description: "Persistent cross-session memory for TanStack AI via Claude-Mem (@ajsai47/tanstack-ai-claude-mem), supporting opt-in local worker HTTP, local stdio MCP (claude-mem@17.18.1), and hosted OAuth 2.1 Streamable-HTTP MCP."
keywords:
  - tanstack ai
  - claude-mem
  - memory
  - mcp
  - community adapter
---

[`@ajsai47/tanstack-ai-claude-mem`](https://github.com/ajsai47/tanstack-ai-claude-mem) implements the [`MemoryAdapter`](../memory/custom-adapter) contract for [Claude-Mem](https://github.com/thedotmack/claude-mem), giving `memoryMiddleware` persistent cross-session recall and storage without static remote API keys.

It is community-maintained under `ajsai47` and connects to any of three verified Claude-Mem transports:

- **Local worker HTTP (opt-in):** `http://127.0.0.1:37777` (or HTTPS on a server you control)
- **Hosted Streamable-HTTP MCP (OAuth 2.1):** `https://cmem.ai/api/mcp` using PKCE + Dynamic Client Registration (no static API keys or PATs)
- **Local stdio MCP (opt-in):** `npx -y claude-mem@17.18.1 mcp` via `@tanstack/ai-mcp/stdio`

## 1. Install

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @ajsai47/tanstack-ai-claude-mem @tanstack/ai-memory @tanstack/ai @tanstack/ai-openai
vue: @ajsai47/tanstack-ai-claude-mem @tanstack/ai-memory @tanstack/ai @tanstack/ai-openai
solid: @ajsai47/tanstack-ai-claude-mem @tanstack/ai-memory @tanstack/ai @tanstack/ai-openai
svelte: @ajsai47/tanstack-ai-claude-mem @tanstack/ai-memory @tanstack/ai @tanstack/ai-openai
preact: @ajsai47/tanstack-ai-claude-mem @tanstack/ai-memory @tanstack/ai @tanstack/ai-openai
angular: @ajsai47/tanstack-ai-claude-mem @tanstack/ai-memory @tanstack/ai @tanstack/ai-openai
vanilla: @ajsai47/tanstack-ai-claude-mem @tanstack/ai-memory @tanstack/ai @tanstack/ai-openai
octane: @ajsai47/tanstack-ai-claude-mem @tanstack/ai-memory @tanstack/ai @tanstack/ai-openai

<!-- ::end:tabs -->

## 2. Use with `memoryMiddleware`

### Local worker (opt-in)

Start your local Claude-Mem worker explicitly, then wire `claudeMem()` into `memoryMiddleware`:

```ts
import { chat } from '@tanstack/ai'
import { memoryMiddleware } from '@tanstack/ai-memory'
import { openaiText } from '@tanstack/ai-openai'
import { claudeMem } from '@ajsai47/tanstack-ai-claude-mem'

declare const session: { userId: string }

export const stream = chat({
  adapter: openaiText('gpt-6.3-astra'),
  messages: [{ role: 'user', content: 'Which cache engine did we select?' }],
  threadId: 'support-chat',
  middleware: [
    memoryMiddleware({
      adapter: claudeMem({
        mode: 'worker',
        worker: { baseUrl: 'http://127.0.0.1:37777' },
      }),
      // Derive userId and tenantId from trusted server session state.
      scope: (ctx) => ({ threadId: ctx.threadId, userId: session.userId }),
    }),
  ],
})
```

### Hosted Streamable-HTTP MCP (`https://cmem.ai/api/mcp`)

Connect to the hosted OAuth 2.1 endpoint (`https://cmem.ai/api/mcp`) with a session OAuth access token:

```ts
import { chat } from '@tanstack/ai'
import { memoryMiddleware } from '@tanstack/ai-memory'
import { openaiText } from '@tanstack/ai-openai'
import {
  CLAUDE_MEM_HOSTED_MCP_URL,
  claudeMem,
} from '@ajsai47/tanstack-ai-claude-mem'

declare function getOAuthAccessToken(): Promise<string>
declare const session: { userId: string }

export const stream = chat({
  adapter: openaiText('gpt-6.3-astra'),
  messages: [{ role: 'user', content: 'Summarize prior deployment decisions.' }],
  threadId: 'ops-chat',
  middleware: [
    memoryMiddleware({
      adapter: claudeMem({
        mode: 'mcp-http',
        mcpHttp: {
          url: CLAUDE_MEM_HOSTED_MCP_URL,
          getAccessToken: getOAuthAccessToken,
        },
      }),
      scope: (ctx) => ({ threadId: ctx.threadId, userId: session.userId }),
    }),
  ],
})
```

### Local stdio MCP (`claude-mem@17.18.1`)

To expose Claude-Mem MCP tools directly over opt-in local stdio without auto-starting background daemons by default, install `@tanstack/ai-mcp` and pass `createClaudeMemStdioConfig()` (`npx -y claude-mem@17.18.1 mcp`) to `@tanstack/ai-mcp/stdio`:

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-mcp
vue: @tanstack/ai-mcp
solid: @tanstack/ai-mcp
svelte: @tanstack/ai-mcp
preact: @tanstack/ai-mcp
angular: @tanstack/ai-mcp
vanilla: @tanstack/ai-mcp
octane: @tanstack/ai-mcp

<!-- ::end:tabs -->

```ts
import { createMCPClient } from '@tanstack/ai-mcp'
import { stdioTransport } from '@tanstack/ai-mcp/stdio'
import { createClaudeMemStdioConfig } from '@ajsai47/tanstack-ai-claude-mem'

export async function connectLocalClaudeMem() {
  return createMCPClient({
    transport: stdioTransport(createClaudeMemStdioConfig()),
  })
}
```

See [Memory](../memory/overview) and [MCP Server Tools](../tools/mcp).

## Scope isolation

`claudeMem()` encodes `tenantId`, `userId`, `threadId`, and `namespace` injectively into Claude-Mem's `project` key using URL-escaped segment delimiters (`:`):

- Reads without a `tenantId` or `userId` never match writes that included them.
- Literal `:` or `_` characters inside scope identifiers cannot collide across scopes.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `mode` | `'worker'` | Transport mode: `'worker'`, `'mcp-http'`, or `'mcp-client'`. |
| `worker.baseUrl` | `'http://127.0.0.1:37777'` | Worker URL. Non-loopback plaintext `http://` is rejected unless `allowInsecureHttp: true`. |
| `mcpHttp.url` | `'https://cmem.ai/api/mcp'` | Streamable-HTTP MCP endpoint (OAuth 2.1 via `getAccessToken`). |
| `topK` | `6` | Maximum fragments returned by `recall`. |
| `projectPrefix` | `'tanstack-ai'` | Namespace prefix for encoded Claude-Mem project keys. |

## Verification & held-out benchmark notes

- **Contract suite:** `@ajsai47/tanstack-ai-claude-mem` passes `runMemoryAdapterContract` from `@tanstack/ai-memory/testkit` across Worker HTTP, Streamable-HTTP MCP, and MCP tool-caller transports.
- **Held-out long-history benchmark (`gemini-2.5-flash`, `seed=20261222`, 72 unseen questions across 256 notes):** Claude-Mem Hybrid (BGE + FTS5 + Chain) ranked #1 overall at **60/72 (83.3%)** (`87.5% Ret@k`, `65.3% Pure%`, `10,975` prompt tokens), and the pure-SQLite worker with zero embeddings scored **54/72 (75.0%)**. Note that in that benchmark, comparison baselines such as `pipecat_mem0` were evaluated as vector-only retrieval proxies without write-time LLM consolidation, `opencode_static`/`gemini_static` modeled a shared monorepo root file, and index lookup latency (`ms`) excluded query-embedding time.

The adapter package source lives on [GitHub](https://github.com/ajsai47/tanstack-ai-claude-mem), and the upstream Claude-Mem project lives at [thedotmack/claude-mem](https://github.com/thedotmack/claude-mem).
