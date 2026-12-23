---
title: Tools
id: tools
order: 6
description: "Give the in-sandbox agent your app's own server tools. They run on your host, with their database, secrets, and closures, over an authenticated MCP tool proxy."
---

A host tool runs in your app, with your database and secrets. The agent in the sandbox calls it. The tool code does not run in the sandbox.

Pass your server tools to `chat()`. TanStack AI bridges them into the sandbox. The agent calls them like any MCP tool, and each tool runs on your host.

## Bridge a tool into the sandbox

1. Define a server tool, the same as for any `chat()` call.
2. Pass it in `tools`, next to `withSandbox`.

```ts
import { chat, toolDefinition } from '@tanstack/ai'
import { GROK_CLI_INSTALL_COMMAND, grokBuildText } from '@tanstack/ai-grok-build'
import {
  createSecrets,
  defineSandbox,
  defineWorkspace,
  githubRepo,
  withSandbox,
} from '@tanstack/ai-sandbox'
import { dockerSandbox } from '@tanstack/ai-sandbox-docker'
import { z } from 'zod'

// Lives on your host. The sandbox never sees it.
const todos = [{ id: '1', userId: 'u1', title: 'Fix the login bug' }]

const getTodos = toolDefinition({
  name: 'getTodos',
  description: 'List the todos of a user.',
  inputSchema: z.object({ userId: z.string() }),
}).server(async ({ userId }) => todos.filter((t) => t.userId === userId))

const repoSandbox = defineSandbox({
  id: 'repo-agent',
  provider: dockerSandbox({ image: 'node:22' }),
  workspace: defineWorkspace({
    source: githubRepo({ repo: 'owner/app' }),
    setup: [GROK_CLI_INSTALL_COMMAND],
    secrets: createSecrets({ XAI_API_KEY: process.env.XAI_API_KEY ?? '' }),
  }),
})

const stream = chat({
  threadId: 'thread-1',
  adapter: grokBuildText('grok-build'),
  messages: [{ role: 'user', content: 'Fix the bugs in the todos of user u1.' }],
  tools: [getTodos],
  middleware: [withSandbox(repoSandbox)],
})
```

The agent can now call `getTodos`. The tool reads `todos` on your host and sends the result into the sandbox.

## Mark a tool as read-only

Set `metadata.annotations` on the tool definition. The agent gets them as the MCP tool annotations.

```ts
import { toolDefinition } from '@tanstack/ai'
import { z } from 'zod'

const searchDocs = toolDefinition({
  name: 'searchDocs',
  description: 'Search the docs.',
  inputSchema: z.object({ query: z.string() }),
  metadata: { annotations: { readOnlyHint: true } },
}).server(async ({ query }) => `Results for ${query}`)
```

Set `readOnlyHint` only when `execute()` changes nothing. The agent trusts it. For example, [Claude Code](https://code.claude.com/docs/en/mcp) can:

- run the calls of the tool in parallel with other read-only calls.
- send a call again after the connection closes.

For the other annotations, see [Tell the host what a tool does](../mcp/server#tell-the-host-what-a-tool-does).

## Use the sandbox from a tool

A server tool can read and write the sandbox of its run. Call `context.get(SandboxCapability)`. It returns the `SandboxHandle` that `withSandbox` opened for this run.

```ts
import { chat, toolDefinition } from '@tanstack/ai'
import { grokBuildText } from '@tanstack/ai-grok-build'
import { SandboxCapability, withSandbox } from '@tanstack/ai-sandbox'
import type { SandboxDefinition } from '@tanstack/ai-sandbox'
import { z } from 'zod'

// The definition from the step above.
declare const repoSandbox: SandboxDefinition

const readPackageName = toolDefinition({
  name: 'readPackageName',
  description: 'Return the name in package.json of the repo.',
  inputSchema: z.object({}),
}).server(async (_input, context) => {
  const sandbox = context?.get?.(SandboxCapability)
  if (!sandbox) return 'No sandbox in this run.'
  const pkg: unknown = JSON.parse(
    await sandbox.fs.read('/workspace/package.json'),
  )
  return typeof pkg === 'object' && pkg !== null && 'name' in pkg
    ? String(pkg.name)
    : 'unknown'
})

const stream = chat({
  threadId: 'thread-1',
  adapter: grokBuildText('grok-build'),
  messages: [{ role: 'user', content: 'What is this package called?' }],
  tools: [readPackageName],
  middleware: [withSandbox(repoSandbox)],
})
```

- `get` throws if the run has no `withSandbox`.
- `context.getOptional(SandboxCapability)` returns `undefined` instead.
- The tool still runs on your host. Only the sandbox calls (`fs.read` here) go to the sandbox.

For other capabilities, see [Read a middleware capability](../tools/server-tools-advanced#read-a-middleware-capability).

## How it works

The agent always has its own native tools (Bash, file edits, search). They run on the sandbox filesystem. Your `chat()` tools go over a host-side MCP tool proxy:

1. The agent calls the tool by name, like any MCP tool.
2. The call crosses the sandbox boundary to your host.
3. The tool's `execute()` runs on your host, with its database handle, secrets, and closures.
4. The result goes back into the sandbox as the tool output.

`execute()` never goes into the sandbox. Only the call and the result cross the boundary.

A random bearer token for each run protects the bridge. Only the agent of this run has that token, so only it can call your tools.

> [!NOTE]
> This page is about your own tools, bridged back to your server. To give the agent third-party MCP servers that it calls directly, declare them on the workspace. See [Provisioning](./provisioning). For server tools in general, see [Server Tools](../tools/server-tools).

## Make sure the sandbox can reach the bridge

The bridge is an HTTP endpoint that the sandbox calls back to. So the sandbox must be able to connect to your server.

| Where it runs | Host the sandbox calls | Setup |
| --- | --- | --- |
| Local process | `localhost` | None. |
| Docker container (`dockerSandbox`) | `host.docker.internal` | None. |
| Docker Sandboxes (`sbxSandbox`) | `host.docker.internal` | A deny or ask allowlist must include `localhost`. `sbxSandbox()` adds it when it writes a real allowlist. |
| Deployed server (production) | A URL your provisioner advertises | Provide a bridge provisioner. |
| Cloud sandbox, driven from your laptop | Your laptop, which has no public URL | Tunnel the bridge with `withNgrokBridge`. |

### Local process and Docker container

The sandbox runs on the same machine as your server. It reaches it on `localhost` (local process) or `host.docker.internal` (Docker container). Bridged tools need no extra setup. If the HTTP listener cannot start, bridge startup rejects with the original Node.js error.

### Docker Sandboxes (`sbxSandbox`)

The guest still calls `host.docker.internal`. The host HTTP proxy changes that host to `localhost` before it checks `sbx policy`. If you write a deny or ask allowlist, allow `localhost` (or let `sbxSandbox()` add it). `denyNetwork` alone does not write that allowlist.

### A deployed server (production)

The default provisioner (`nodeHttpBridgeProvisioner`) binds loopback and tells the sandbox to call `127.0.0.1` (`host.docker.internal` for Docker). It does not read your public host from the request. So a remote sandbox cannot reach it, even from a deployed server.

Provide your own `ToolBridgeProvisioner` from a chat middleware with `provideToolBridgeProvisioner(ctx, provisioner)`. Its `provision()` returns the bridge with a `url` the sandbox can reach, for example your server's public URL. `withNgrokBridge` from `@tanstack/ai-sandbox/ngrok` is a working example. Every call still needs the bearer token for the run, so a public endpoint is safe.

The Cloudflare package ships its own provisioner, so the edge setup needs no extra step. See [Cloudflare](./cloudflare).

### A cloud sandbox, driven from your laptop

A cloud provider (Daytona, Vercel, Sprites, and the others) runs a remote VM. In local dev, that VM cannot call your `localhost`, and your laptop has no public URL.

The `@tanstack/ai-sandbox/ngrok` subpath tunnels the bridge through [ngrok](https://ngrok.com):

1. Install the optional peer dependency `@ngrok/ngrok`:

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @ngrok/ngrok
vue: @ngrok/ngrok
solid: @ngrok/ngrok
svelte: @ngrok/ngrok
preact: @ngrok/ngrok
angular: @ngrok/ngrok
vanilla: @ngrok/ngrok
octane: @ngrok/ngrok

<!-- ::end:tabs -->

2. Set `NGROK_AUTHTOKEN`.
3. Add `withNgrokBridge` **after** `withSandbox(...)`:

```ts
import { chat } from '@tanstack/ai'
import { grokBuildText } from '@tanstack/ai-grok-build'
import { withSandbox } from '@tanstack/ai-sandbox'
import { withNgrokBridge } from '@tanstack/ai-sandbox/ngrok'
import { repoSandbox } from './sandbox'
import { getTodos } from './tools'

chat({
  threadId: 'thread-1',
  adapter: grokBuildText('grok-build'),
  messages: [{ role: 'user', content: 'Fix the bugs in the todos of user u1.' }],
  tools: [getTodos],
  // Cloud provider in local dev: tunnel the bridge so the remote sandbox can
  // reach it. Local process and Docker do not need this.
  middleware: [withSandbox(repoSandbox), withNgrokBridge],
})
```

`withNgrokBridge` is for local dev only. In production your deployed server is already reachable, so you ship without it.
