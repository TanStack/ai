# TanStack AI Examples

This directory contains comprehensive examples demonstrating TanStack AI across multiple TypeScript frameworks.

## Quick Start

Choose an example based on your use case:

- **Want the smallest React + Start chat?** → [Basic Chat](#basic-chat)
- **Want a chat server written with Effect?** → [Effect Chat](#effect-chat)
- **Want a listing that waits for approval?** → [Workflow listing](#workflow-listing)
- **Want a phone agent you can talk to?** → [Voice Support Agent](#voice-support-agent)
- **Want an image from a prompt?** → [Generate Image](#generate-image)
- **Want animation clips for a game ability?** → [Generate Motion](react/generate-motion/README.md)
- **Want a game-ready 3D model from text?** → [Game Asset Pipeline](#game-asset-pipeline)
- **Want a walking 3D character from text?** → [Tripo Animated Character](#tripo-animated-character)
- **Want a table that fills as JSON streams?** → [Streaming Structured Table](#streaming-structured-table)
- **Want typed ticket routing?** → [Evaluate](#evaluate)
- **Want a blog desk with three agents?** → [Subagents](#subagents)
- **Want your own MCP server?** → [MCP server](#mcp-server)
- **Want to sandbox untrusted tool or endpoint code?** → [Secure Sandbox Tools](#secure-sandbox-tools)
- **Want an agent in the terminal?** → [Harness CLI](#harness-cli)
- **Want a signed MCP webhook?** → [MCP Events](#mcp-events)
- **Want the model to use a web page?** → [Computer Use](#computer-use)
- **Want to control your computer from a prompt?** → [TanDive](#tandive)
- **Want the model to sign in without seeing the password?** → [Computer Use Login](#computer-use-login)
- **Want a full-stack TypeScript app?** → [TanStack Chat (ts-react-chat)](#tanstack-chat-ts-react-chat)
- **Need a live world stream?** → [World generation (ts-react-chat)](#world-generation-ts-react-chat)
- **Need a vanilla JS frontend?** → [Vanilla Chat](#vanilla-chat)
- **Multi-User TypeScript chat app?** → [Group Chat (ts-group-chat)](#group-chat-ts-group-chat)
- **Polyglot AG-UI backends (Go/Rust/PHP/Zig/Bash/Python)?** → [AG-UI Polyglot Echo (ag-ui)](#ag-ui-polyglot-echo-ag-ui)

## TypeScript Examples

### Basic Chat

A slim TanStack Start chat. One provider (OpenRouter). You paste your own key.

**Path:** `examples/react/basic-chat`

**Getting Started:**

```bash
pnpm --filter basic-chat dev
```

Open http://localhost:3100. Paste an OpenRouter key. Send a message.

📖 [Full Documentation](react/basic-chat/README.md)

---

### Effect Chat

A slim TanStack Start chat with an Effect server. One provider (OpenAI). `@tanstack/ai-effect` streams the chat, and one tool is an Effect that reads a service from a Layer.

**Path:** `examples/react/effect-chat`

**Getting Started:**

```bash
pnpm --filter effect-chat dev
```

Put `OPENAI_API_KEY` in `.env.local`. Open http://localhost:3100. Send `What is the weather in Oslo?`.

📖 [Full Documentation](react/effect-chat/README.md)

---

### Workflow listing

A product listing that stays stored. A person approves it, then the catalog event resumes the same run. The model does not run again.

**Path:** `examples/react/workflow-listing`

**Getting Started:**

```bash
pnpm --filter workflow-listing dev
```

Put `OPENAI_API_KEY` in `.env.local`. Open http://localhost:3100. Click Draft, then Approve, then Catalog published.

📖 [Full Documentation](react/workflow-listing/README.md)

---

### Voice Support Agent

A phone support agent for TanStack AI. Talk into the microphone, and the agent answers from the docs. Point a Twilio number at it to take real calls.

**Path:** `examples/react/voice-support-agent`

**Getting Started:**

```bash
pnpm --filter voice-support-agent dev
```

Set `OPENAI_API_KEY` and `ELEVENLABS_API_KEY` in `.env.local`. The defaults listen and speak with ElevenLabs and think with OpenAI. Open http://localhost:3100. Click Start call and ask a question.

📖 [Full Documentation](react/voice-support-agent/README.md)

---

### Generate Image

A slim TanStack Start image app. One provider (OpenRouter). You paste your own key.

**Path:** `examples/react/generate-image`

**Getting Started:**

```bash
pnpm --filter generate-image dev
```

Open http://localhost:3100. Paste an OpenRouter key. Type a prompt. Click Generate.

📖 [Full Documentation](react/generate-image/README.md)

---

### Game Asset Pipeline

A slim TanStack Start app that turns one line of text into a game-ready 3D model. One provider (fal). Four steps: concept art, a low-poly mesh, a new skin, and the mesh painted with that skin. You paste your own key.

**Path:** `examples/react/game-asset-pipeline`

**Getting Started:**

```bash
pnpm --filter game-asset-pipeline dev
```

Open http://localhost:3100. Paste a fal key. Click each step in order. Each 3D step takes a few minutes.

📖 [Full Documentation](react/game-asset-pipeline/README.md)

---

### Tripo Animated Character

A slim TanStack Start app that turns one line of text into a 3D character that walks. One provider (Tripo). Three steps: a model, a skeleton, and the walk animation. The server reads `TRIPO_API_KEY`.

**Path:** `examples/react/tripo-animated-character`

**Getting Started:**

```bash
pnpm --filter tripo-animated-character dev
```

Set `TRIPO_API_KEY` in `.env` first. Open http://localhost:3100. Describe a character, then click **Make character**. The steps take a few minutes.

📖 [Full Documentation](react/tripo-animated-character/README.md)

---

### Streaming Structured Table

A slim TanStack Start app. One schema. `chat({ outputSchema, stream: true })` fills a table as JSON streams in.

**Path:** `examples/react/streaming-structured-table`

**Getting Started:**

```bash
pnpm --filter streaming-structured-table dev
```

Open http://localhost:3100. Paste an OpenRouter key. Send `Compare 6 JavaScript frameworks`.

📖 [Full Documentation](react/streaming-structured-table/README.md)

---

### Subagents

A slim TanStack Start chat. Three named agents: researcher, SEO, and writer. Jev picks the agents for each turn. Research and SEO run together, and the writer runs after them. The UI shows a nested card for each.

**Path:** `examples/react/subagents`

**Getting Started:**

```bash
pnpm --filter subagents dev
```

Open http://localhost:3100. Paste an OpenRouter key. Ask for research, SEO titles, or a draft.

📖 [Full Documentation](react/subagents/README.md)

---

### Persisted subagents

The blog desk from the subagents example, with a saved chat. A refresh keeps the messages and the cards. A refresh during a run continues that run.

**Path:** `examples/react/subagents-persisted`

**Getting Started:**

```bash
pnpm --filter subagents-persisted dev
```

Open http://localhost:3105. Paste an OpenRouter key. Send a prompt. Then refresh the page.

📖 [Full Documentation](react/subagents-persisted/README.md)

---

### Evaluate

A slim TanStack Start app. Paste a support ticket. The app shows queue, urgency, and refund.

**Path:** `examples/react/evaluate`

**Getting Started:**

```bash
pnpm --filter evaluate dev
```

Open http://localhost:3100. For a hosted provider, add its key in `.env`. For Ollaya, run `ollaya serve` and `ollaya pull laya:latest`. Pick a provider. Click Submit.

📖 [Full Documentation](react/evaluate/README.md)

---

### MCP server

A slim TanStack Start app. One tool, one resource, and one prompt. The page calls that server.

**Path:** `examples/react/mcp-server`

**Getting Started:**

```bash
pnpm --filter mcp-server dev
```

Open http://localhost:3100. Click Call the server.

📖 [Full Documentation](react/mcp-server/README.md)

---

### Secure Sandbox Tools

A slim TanStack Start app. One provider (OpenAI). A chat tool and a server function each run their body in a QuickJS isolate that can only call the facades you inject.

**Path:** `examples/react/secure-sandbox-tools`

**Getting Started:**

```bash
pnpm --filter secure-sandbox-tools dev
```

Open http://localhost:3100. Click the four sandbox buttons. Set `OPENAI_API_KEY` and ask "Is SKU-123 in stock?".

📖 [Full Documentation](react/secure-sandbox-tools/README.md)

---

### Harness CLI

A notes assistant in the terminal. A harness with two tools, run by `runCli`, with a small Ink screen on the session view.

**Path:** `examples/harness-cli`

**Getting Started:**

```bash
OPENAI_API_KEY=sk-... pnpm --filter harness-cli-example start
```

Ask it to save a note. Press `y` to approve the write.

📖 [Full Documentation](harness-cli/README.md)

---

### MCP Events

A slim TanStack Start app. Subscribe to `incident.created`, then receive a signed webhook.

**Path:** `examples/react/mcp-events`

**Getting Started:**

```bash
pnpm --filter mcp-events dev
```

Open http://127.0.0.1:3101. Click Subscribe, then Emit incident.

📖 [Full Documentation](react/mcp-events/README.md)

---

### Computer Use

A slim TanStack Start app. The model opens tanstack.com in Chromium and finds the computer use docs. One provider (OpenAI). Each screenshot shows in the chat.

**Path:** `examples/react/computer-use`

**Getting Started:**

```bash
pnpm --filter computer-use exec playwright-core install chromium
pnpm --filter computer-use dev
```

Set `OPENAI_API_KEY` in `.env.local`. Open http://localhost:3100. Click Send.

📖 [Full Documentation](react/computer-use/README.md)

---

### TanDive

A chat with your own Mac or Windows desktop plugged in. Set `OPENAI_API_KEY` in `examples/react/tandive/.env.local`. Open http://localhost:3100 and send a task.

```bash
pnpm --filter tandive dev
```

[Example setup](react/tandive/README.md) and [TanDive tutorial](../docs/tutorials/tandive.md)

---

### Computer Use Login

A TanStack Start app on the harness. The model uses a Docker desktop with Chromium. When a site asks for a password, a card in the chat asks you, and the server fills the form. The model never sees the password.

**Path:** `examples/react/computer-use-login`

**Getting Started:**

```bash
pnpm --filter computer-use-login build:desktop
pnpm --filter computer-use-login dev
```

Start Docker first. Set `OPENAI_API_KEY` in `.env.local`. Open http://localhost:3100. Click Send.

📖 [Full Documentation](react/computer-use-login/README.md)

---

### TanStack Chat (ts-react-chat)

A full-featured chat application built with the TanStack ecosystem.

**Tech Stack:**

- TanStack Start (full-stack React framework)
- TanStack Router (type-safe routing)
- TanStack Store (state management)
- `@tanstack/ai` (AI backend)
- `@tanstack/ai-react` (React hooks)
- `@tanstack/ai-client` (headless client)

**Features:**

- ✅ Real-time streaming with OpenAI GPT-4o
- ✅ Automatic tool execution loop
- ✅ Rich markdown rendering
- ✅ Conversation management
- ✅ Modern UI with Tailwind CSS

**Getting Started:**

```bash
cd examples/ts-react-chat
pnpm install
cp env.example .env
# Edit .env and add your OPENAI_API_KEY
pnpm start
```

📖 [Full Documentation](ts-react-chat/README.md)

---

### Group Chat (ts-group-chat)

A real-time multi-user chat application with AI integration, demonstrating WebSocket-based communication and TanStack AI.

**Tech Stack:**

- TanStack Start (full-stack React framework)
- TanStack Router (type-safe routing)
- Cap'n Web RPC (bidirectional WebSocket RPC)
- `@tanstack/ai` (AI backend)
- `@tanstack/ai-anthropic` (Claude adapter)
- `@tanstack/ai-client` (headless client)
- `@tanstack/ai-react` (React hooks)

**Features:**

- ✅ Real-time multi-user chat with WebSocket
- ✅ Online presence tracking
- ✅ AI assistant (Claude) integration with queuing
- ✅ Message broadcasting to all users
- ✅ Modern chat UI (iMessage-style)
- ✅ Username-based authentication (no registration)

**Getting Started:**

```bash
cd examples/ts-group-chat
pnpm install
cp .env.example .env
# Edit .env and add your ANTHROPIC_API_KEY
pnpm dev
```

Open `http://localhost:4000` in multiple browser tabs to test multi-user functionality.

**Key Concepts:**

- **WebSocket RPC**: Uses Cap'n Web RPC for type-safe bidirectional communication
- **AI Queuing**: Claude requests are queued and processed sequentially
- **Real-time Updates**: Messages and online users update in real-time
- **Message Broadcasting**: Server broadcasts messages to all connected clients

📖 [Full Documentation](ts-group-chat/README.md)

---

### Reranking (ts-react-rerank)

A single-page app that reorders a fixed set of support articles by relevance to
a query, showing the original order and the reranked order side by side.

**Tech Stack:**

- TanStack Start (full-stack React framework)
- `@tanstack/ai` (the `rerank()` activity)
- `@tanstack/ai-cohere` (Cohere rerank adapter)
- `@tanstack/ai-openrouter` (OpenRouter rerank adapter)

**Features:**

- ✅ One `rerank()` call, two providers behind a dropdown
- ✅ Object documents — the original typed object comes back on each result
- ✅ Relevance scores and original position per document
- ✅ `topN` control and search-unit usage reporting
- ✅ API keys stay on the server

**Getting Started:**

```bash
cd examples/ts-react-rerank
pnpm install
cp .env.example .env
# Add COHERE_API_KEY and/or OPENROUTER_API_KEY — you only need the one you pick
pnpm dev
```

📖 [Full Documentation](ts-react-rerank/README.md)

---

### World generation (ts-react-chat)

Pick a Reactor model for a live
steerable stream, or a Marble model for a finished 3D World Labs world.

```bash
cd examples/ts-react-chat
pnpm install
pnpm dev
```

Open **Media** and select the World tab. Paste a Reactor key (`REACTOR_API_KEY`) or a World Labs
key (`WORLDLABS_API_KEY`).

---

### Vanilla Chat

A framework-free chat application using pure JavaScript and `@tanstack/ai-client`.

**Tech Stack:**

- Vanilla JavaScript (no frameworks!)
- `@tanstack/ai-client` (headless client)
- Vite (dev server)

**Features:**

- ✅ Pure vanilla JavaScript
- ✅ Real-time streaming messages
- ✅ Beautiful, responsive UI
- ✅ No framework dependencies

**Getting Started:**

```bash
cd examples/vanilla-chat
pnpm install
pnpm start
```

📖 [Full Documentation](vanilla-chat/README.md)

---

### AG-UI Polyglot Echo (ag-ui)

A React SPA that connects to **Go, Rust, PHP, Zig, Bash, and Python chat servers** over the AG-UI SSE protocol, with each backend streaming OpenAI or Anthropic completions. Toolchain detection writes `public/servers.json`; unavailable backends show setup instructions in the UI.

**Tech Stack:**

- React + Vite (SPA)
- `@tanstack/ai-react` + `@tanstack/ai-react/ui`
- Go chat server (`net/http`, `:8001`)
- Rust chat server (Axum, `:8002`)
- PHP chat server (built-in server + curl, `:8003`)
- Zig chat server (stdlib HTTP, `:8004`)
- Bash chat server (socat + curl + jq, `:8005`)
- Python chat server (stdlib HTTP + urllib, `:8006`)

**Features:**

- ✅ Backend picker (Go | Rust | PHP | Zig | Bash | Python)
- ✅ Toolchain-gated `dev:all` + `servers.json` availability
- ✅ Setup instructions when a runtime is missing (or disabled via `AGUI_DISABLE_SERVERS`)
- ✅ Provider picker (OpenAI | Anthropic)
- ✅ Hand-rolled AG-UI SSE in six languages
- ✅ Streaming LLM responses via env API keys

**Getting Started:**

```bash
cd examples/ag-ui
pnpm install
cp .env.example .env
pnpm dev:all
```

Install whichever backends you want to run locally (Go, Rust, PHP, Zig, Bash, Python) plus provider API keys. The Bash server uses Bash 4+, curl, jq, and socat (`brew install bash jq socat`). To simulate missing runtimes: `AGUI_DISABLE_SERVERS=php,zig,bash,python pnpm dev:all`.

📖 [Full Documentation](ag-ui/README.md)

---

## Architecture Patterns

### Full-Stack TypeScript

Use TanStack AI end-to-end in TypeScript:

```
Frontend (React)
  ↓ (useChat hook)
@tanstack/ai-react
  ↓ (ChatClient)
@tanstack/ai-client
  ↓ (SSE/HTTP)
Backend (TanStack Start API Route)
  ↓ (chat() function)
@tanstack/ai
  ↓ (adapter)
AI Provider (OpenAI/Anthropic/etc.)
```

**Example:** [TanStack Chat (ts-react-chat)](ts-react-chat/README.md)

## Common Patterns

### Server-Sent Events (SSE) Streaming

All examples use SSE for real-time streaming:

**Backend:**

```typescript
import { chat, toServerSentEventsResponse } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'

const stream = chat({
  adapter: openaiText(),
  model: 'gpt-4o',
  messages,
})

return toServerSentEventsResponse(stream)
```

**Frontend:**

```typescript
import { ChatClient, fetchServerSentEvents } from '@tanstack/ai-client'

const client = new ChatClient({
  connection: fetchServerSentEvents('/api/chat'),
})
```

### Automatic Tool Execution

The TypeScript backend (`@tanstack/ai`) automatically handles tool execution:

```typescript
import { chat, toolDefinition } from '@tanstack/ai'
import { z } from 'zod'

// Step 1: Define the tool schema
const weatherToolDef = toolDefinition({
  name: 'getWeather',
  description: 'Get weather for a location',
  inputSchema: z.object({
    location: z.string().describe('The city and state, e.g. San Francisco, CA'),
  }),
  outputSchema: z.object({
    temp: z.number(),
    condition: z.string(),
  }),
})

// Step 2: Create server implementation
const weatherTool = weatherToolDef.server(async ({ location }) => {
  // This is called automatically by the SDK
  return { temp: 72, condition: 'sunny' }
})

const stream = chat({
  adapter: openaiText(),
  model: 'gpt-4o',
  messages,
  tools: [weatherTool], // SDK executes these automatically
})
```

Clients receive:

- `content` chunks - text from the model
- `tool_call` chunks - when the model calls a tool
- `tool_result` chunks - results from tool execution
- `done` chunk - conversation complete

---

## Development Tips

### Environment Variables

Each example has an `env.example` file. Copy it to `.env` and add your API keys:

```bash
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
```

### Building for Production

```bash
pnpm build
```

---

## Contributing

When adding new examples:

1. **Create a README.md** with setup instructions
2. **Add an env.example** file with required environment variables
3. **Document the tech stack** and key features
4. **Include usage examples** with code snippets
5. **Update this README** to list your example

---

## Learn More

- 📖 [Main README](../README.md) - Project overview
- 📖 [Documentation](../docs/) - Comprehensive guides
- 📖 [TypeScript Packages](../packages/) - Core libraries

---

Built with ❤️ by the TanStack community
