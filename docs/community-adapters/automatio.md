---
title: Automatio
id: automatio-adapter
order: 3
description: "Give a TanStack AI chat server tools that search the web, read a page, take a screenshot, or hand a longer job to a separate Automatio agent."
keywords:
  - tanstack ai
  - automatio
  - server tools
  - web search
  - screenshot
  - agent
  - community adapter
---

[`@automatio-ai/tanstack-ai`](https://github.com/automatio-co/automatio-js/tree/main/packages/tanstack-ai) adds four [server tools](../tools/server-tools) to `chat()`. They call the [Automatio](https://automatio.ai) API and work with every model that supports tools. Automatio maintains the package.

| Tool | What it does | Returns |
| --- | --- | --- |
| `automatioSearch()` | Searches the web | `title`, `url`, `description`, `date` of each page |
| `automatioReadPage()` | Reads one page | `url`, `title`, `content` as Markdown |
| `automatioScreenshot()` | Takes a picture of a page | `screenshotUrl`, `title`, `expiresAt` |
| `automatioRunTask()` | Gives a goal to a separate agent that searches and reads in its own context | `id`, `status`, `result`, `creditsSpent` |

## 1. Install

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @automatio-ai/tanstack-ai @tanstack/ai
vue: @automatio-ai/tanstack-ai @tanstack/ai
solid: @automatio-ai/tanstack-ai @tanstack/ai
svelte: @automatio-ai/tanstack-ai @tanstack/ai
preact: @automatio-ai/tanstack-ai @tanstack/ai
angular: @automatio-ai/tanstack-ai @tanstack/ai
vanilla: @automatio-ai/tanstack-ai @tanstack/ai
octane: @automatio-ai/tanstack-ai @tanstack/ai

<!-- ::end:tabs -->

## 2. Set the API key

Create an API key in [Automatio](https://automatio.ai/integrations?tab=api-keys) and put it in the environment of your server:

```bash
AUTOMATIO_API_KEY=your-key
```

Every call spends credits of the key's owner. For `automatioRunTask()`, switch on agent runs for the key.

## 3. Add the tools to a chat

```ts
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { automatioReadPage, automatioSearch } from '@automatio-ai/tanstack-ai'

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request)

  const stream = chat({
    adapter: openaiText('gpt-6.1-sol'),
    messages,
    threadId,
    runId,
    tools: [automatioSearch(), automatioReadPage()],
  })

  return toServerSentEventsResponse(stream)
}
```

`automatioTools()` returns all four tools. When a call is refused, for example because the key has no credits left, the model reads the reason.

## Give a longer job to a separate agent

`automatioRunTask()` waits up to 10 minutes for the result. Set `maxWaitMs` to stop waiting earlier, for example below the time limit of your host:

```ts
import { automatioRunTask } from '@automatio-ai/tanstack-ai'

export const research = automatioRunTask({ maxWaitMs: 120_000 })
```

The task keeps running after that. The tool then returns the `status` `running` and the `id` of the task, and you can read it later with the [`automatio`](https://www.npmjs.com/package/automatio) client.

## Options

Every tool takes the same options.

| Option | Default | What it does |
| --- | --- | --- |
| `apiKey` | `process.env.AUTOMATIO_API_KEY` | Automatio API key |
| `maxWaitMs` | `600000` | How long `automatioRunTask()` waits for a result |
| `pollMs` | `4000` | Time between two looks at a running task |
| `fetch` | `globalThis.fetch` | Your own `fetch`, for a proxy or a test |

## Resources

- [Source](https://github.com/automatio-co/automatio-js/tree/main/packages/tanstack-ai)
- [npm package](https://www.npmjs.com/package/@automatio-ai/tanstack-ai)
- [Automatio API documentation](https://automatio.ai/api-docs)
