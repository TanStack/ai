<div align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="https://tanstack.com/api/readme/ai.png?theme=dark"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="https://tanstack.com/api/readme/ai.png"
    />
    <img
      src="https://tanstack.com/api/readme/ai.png"
      alt="TanStack AI"
      width="900"
    />
  </picture>
</div>

<br />

# @tanstack/ai-computer-use

Run typed actions on a browser or desktop. You can run a known sequence locally, stream actions from a text adapter or let a model with a computer tool use screenshots.

## Installation

```bash
pnpm add @tanstack/ai @tanstack/ai-computer-use zod
```

You also need a driver:

```bash
# A browser page for each thread
pnpm add @tanstack/ai-computer-playwright playwright-core
npx playwright-core install chromium

# A Linux desktop in a sandbox for each thread (E2B, Daytona, Docker, ...)
pnpm add @tanstack/ai-computer-sandbox @tanstack/ai-sandbox-e2b
```

## Run a local task

Name the controls and pass the steps to `runPlan`. This example checks the starting value and the resulting text without a model or API key.

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'

const computer = createComputerUse({
  driver: playwrightComputer({
    startUrl: 'data:text/html,<label>Post<textarea></textarea></label>',
    controls: { Post: 'textbox' },
  }),
})
try {
  const result = await computer.runPlan({
    steps: [{ type: 'fill', name: 'Post', text: 'Hello from TanStack AI' }],
  })
  console.log(result.status) // verified
} finally {
  await computer.close()
}
```

For a button press, add a `verify` function to the step to check its effect. See [TanDive](https://tanstack.com/ai/latest/docs/tutorials/tandive) to give the model desktop and browser tasks in your own words.

## Use screenshots in chat

Install `@tanstack/ai-openai` and set `OPENAI_API_KEY` on the server. For other [compatible models](https://tanstack.com/ai/latest/docs/computer-use/computer-use#model-support), use the matching adapter.

1. Create the computer from a driver, one time, at module scope.
2. Give `tools`, `middleware`, `interrupt`, and the thread id to `chat()`:

```typescript group=computer-use
import { chat } from '@tanstack/ai'
import type { ModelMessage } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'

declare const messages: Array<ModelMessage>
declare const threadId: string

const computerUse = createComputerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
})

const stream = chat({
  adapter: openaiText('gpt-6.3-astra'),
  messages,
  threadId, // the thread id of the client
  tools: computerUse.tools,
  middleware: [computerUse.middleware],
  interrupts: [computerUse.interrupt],
})
```

3. On the client, register the safety-check interrupt:

```typescript
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import { computerSafetyCheck } from '@tanstack/ai-computer-use'

useChat({
  connection: fetchServerSentEvents('/api/chat'),
  threadId: 'support-42',
  interrupts: [computerSafetyCheck],
})
```

`computerSafetyCheck` is the same object as `interrupt`. The client can import it without the driver.

4. When a conversation ends, close its machine:

```typescript group=computer-use
await computerUse.close(threadId) // the machine of one thread
await computerUse.close() // every thread, then the browser
```

## What it does

- In one thread, actions run one at a time, in call order.
- A driver factory gives each `threadId` its own machine and action queue.
- A driver that you pass in is one machine. Its actions run one at a time, across all threads.
- Safety-check approvals belong to one thread.
- The default tool is `computer`. Automatic foreground controls add `accessibility`. A driver with navigation adds `navigate`. `navigate` opens only `http:` and `https:` URLs.
- A normal action returns a screenshot 250 ms later. Set `screenshotDelay` to change that wait.
- An OpenAI batch returns one screenshot, after the last action.
- `zoom` returns a region image, and `cursor_position` returns text. Neither takes another screenshot.
- When an action fails, the other actions of the same model turn do not run.
- OpenAI can attach safety checks to an action. The action waits until a person approves it. When the person declines, the action does not run.

## What your application owns

- **A stable thread id.** `chat()` requires a `threadId`, and nothing makes one for you. Pass the same id on each request of a conversation. A new id starts a new thread, and a driver factory then makes a new machine for that thread.
- **The idle time.** A thread that stays idle for `idleTimeout` closes. The default is 10 minutes. `false` keeps every thread until `close`.
- **One server process.** The machines live in the memory of one process.
- **The network.** The browser can open every address that your server can reach. Run it where that is safe.
- **A driver you pass in.** `createComputerUse` never closes it.

## Docs

See [Computer Use](https://tanstack.com/ai/latest/docs/computer-use/computer-use).
