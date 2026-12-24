---
title: Computer Use
id: computer-use
order: 1
description: "Run typed steps in a browser or desktop app. Add a streaming text model to plan actions, or let a model with a computer tool use screenshots."
keywords:
  - tanstack ai
  - computer use
  - createComputerUse
  - playwrightComputer
  - browser agent
  - playwright
---

Use `createComputerUse` to run a task in a browser or a desktop app. Choose how much the model decides.

- **You know the steps.** [Name the controls](./drivers#use-named-browser-controls) and pass `steps` to `computer.runPlan()`.
- **You want a model to plan.** Give a [streaming text adapter](./action-resolver#choose-a-planner) the task and the controls it can use. Your app checks each action.
- **You need the model to explore.** Give `chat()` a browser and a model with a native computer tool. It sees screenshots and chooses where to click or type. To use your own desktop from a chat, [build TanDive](../tutorials/tandive).

This guide sets up the third option. Each chat thread gets its own browser page. For the full React app, follow the [Computer Use tutorial](../tutorials/computer-use).

## 1. Install

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai @tanstack/ai-openai @tanstack/ai-react @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
vue: @tanstack/ai @tanstack/ai-openai @tanstack/ai-vue @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
solid: @tanstack/ai @tanstack/ai-openai @tanstack/ai-solid @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
svelte: @tanstack/ai @tanstack/ai-openai @tanstack/ai-svelte @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
preact: @tanstack/ai @tanstack/ai-openai @tanstack/ai-preact @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
angular: @tanstack/ai @tanstack/ai-openai @tanstack/ai-angular @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
vanilla: @tanstack/ai @tanstack/ai-openai @tanstack/ai-client @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
octane: @tanstack/ai @tanstack/ai-openai @tanstack/ai-octane @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod octane

<!-- ::end:tabs -->

Then download Chromium one time:

```bash
npx playwright-core install chromium
```

## 2. Give the model a browser

Set `OPENAI_API_KEY` on the server for the example below. To change providers, swap the adapter and keep the same computer.

| Install | Pass to `adapter` | Set on the server |
| --- | --- | --- |
| `@tanstack/ai-openai` | `openaiText('gpt-6.3-astra')` | `OPENAI_API_KEY` |
| `@tanstack/ai-anthropic` | `anthropicText('claude-opus-5-5')` | `ANTHROPIC_API_KEY` |
| `@tanstack/ai-gemini` | `geminiText('gemini-4-hydrogen')` | `GEMINI_API_KEY` |

Create the computer once at module scope. Pass its `tools`, `middleware` and `interrupt` to `chat()` with each request's `threadId`.

```ts
// app/api/chat/route.ts
import { chat, chatParamsFromRequest, toServerSentEventsResponse } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'

const computerUse = createComputerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
})

export async function POST(request: Request) {
  const params = await chatParamsFromRequest(request)
  const stream = chat({
    adapter: openaiText('gpt-6.3-astra'),
    messages: params.messages,
    threadId: params.threadId,
    runId: params.runId,
    ...(params.parentRunId ? { parentRunId: params.parentRunId } : {}),
    ...(params.resume ? { resume: params.resume } : {}),
    tools: computerUse.tools,
    middleware: [computerUse.middleware],
    interrupts: [computerUse.interrupt],
  })
  return toServerSentEventsResponse(stream)
}
```

> [!WARNING]
> Run the browser in a network where it cannot reach private services. The browser can open every address that your server can reach. See [Keep the browser away from private addresses](#keep-the-browser-away-from-private-addresses).

Does your agent run in a [harness](../harness/overview)? Use the `computerUse()` plugin with the same driver. It stores each screenshot in the media store of the session, and asks about safety checks through `permissions()`. See [Give your agent a computer](../harness/computer-use).

## 3. Register the interrupt on the client

Give `computerSafetyCheck` to `useChat`. It is the same object as `computerUse.interrupt`, and it does not load the driver or Playwright on the client.

```tsx
// app/chat.tsx
import { useState } from 'react'
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import { computerSafetyCheck } from '@tanstack/ai-computer-use'

export function Chat() {
  const [input, setInput] = useState('')
  const { messages, sendMessage } = useChat({
    connection: fetchServerSentEvents('/api/chat'),
    threadId: 'support-chat',
    interrupts: [computerSafetyCheck],
  })

  return (
    <>
      {messages.map((message) => (
        <div key={message.id}>
          {message.parts.map((part, index) =>
            part.type === 'text' ? <p key={index}>{part.content}</p> : null,
          )}
        </div>
      ))}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          sendMessage(input)
          setInput('')
        }}
      >
        <input value={input} onChange={(event) => setInput(event.target.value)} />
        <button type="submit">Send</button>
      </form>
    </>
  )
}
```

To show an approval card when a safety check pauses the run, see [Safety checks](./safety-checks).

## 4. Try it

Start the app and send this message:

```text
Go to https://tanstack.com/ai and tell me the title of the page.
```

The model calls `navigate`, reads the screenshot, and answers in the chat. You now have a browser agent.

## How it works

For a single task, [call `computer.run({ adapter, task })`](./drivers#run-desktop-and-browser-tasks). It calls `chat` and returns the text and chunks. Set `maxIterations` to change the default limit of 15.

For streaming or [approval and resume](./safety-checks), pass these parts of `createComputerUse` to `chat`.

- `tools`: the `computer` tool and the `navigate` tool. With `computer`, the model clicks, types, and takes screenshots. With `navigate`, it opens a URL.
- `middleware`: stops the rest of a turn after a failed action. It also handles [safety checks](./safety-checks) when the provider sends them.
- `interrupt`: asks a person to approve an action that has a safety check.

Chromium starts on the first action. Each thread gets a new page on its own first action, and that page opens `startUrl`. After each action, the model gets a new screenshot.

Do simple steps, like a wait for a page to load, still wait on the model? An [action resolver](./action-resolver) answers them with your own fast code.

Do you need a full Linux desktop or your own computer, and not a browser page? See [Drivers](./drivers). For a machine that no driver controls, see [Custom driver](./custom-driver).

## Advanced

### One page for each thread

Each `threadId` gets its own machine. With `playwrightComputer()`, the machine is a browser context with one page:

- Each thread has its own cookies and storage.
- Each thread has its own action queue and its own safety-check approvals.
- All threads share one Chromium process.

Give a stable `threadId` to `chat()`. If the id changes on each request, each request gets a new page.

`useChat` sends the same thread id with each request of a chat. `chatParamsFromRequest` reads it, as in the route above.

### Close the pages

Each open page uses memory on your server. When a conversation ends, close the page of its thread. When the server stops, close all pages:

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'

declare const threadId: string

const computerUse = createComputerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
  idleTimeout: 30 * 60_000,
})

// The conversation ended. Close the page of this thread.
await computerUse.close(threadId)

// The server stops. Close every page, then Chromium.
await computerUse.close()
```

A thread that stays idle closes by itself. `idleTimeout` sets this time in ms:

- The default is 10 minutes.
- When the time ends, the page of the thread closes. The next action of that thread opens a new page at `startUrl`.
- `false` keeps every thread open until you call `close`.

### Keep the browser away from private addresses

The browser can open every address that your server can reach. For example, a page can link to an internal admin page or to a cloud metadata URL.

The `navigate` tool accepts only `http:` and `https:` URLs. It does not block private addresses.

To keep the machine off your network, use a [sandbox driver](./drivers#linux-desktop-in-a-sandbox), for example E2B.

### What the model can do

The model clicks, double-clicks, drags, moves the mouse, scrolls, types text, and presses key combos. It can also wait.

- A normal action returns a screenshot 250 ms later, so the page can settle. An OpenAI batch returns one screenshot after the last action.
- When one model turn has several Anthropic computer calls, only the last call returns a screenshot. See [One screenshot per turn](#one-screenshot-per-turn).
- `zoom` returns an image of one region. `cursor_position` returns the mouse position as text. Neither takes another screenshot.
- `navigate` opens a URL, then returns a screenshot.

If a page updates slowly or animates for a long time, set a longer `screenshotDelay` in ms:

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'

const computerUse = createComputerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
  screenshotDelay: 1000,
})
```

### Wait for a stable screen

Give `screenshotDelay` a time limit and a polling interval. The driver takes the first screenshot immediately.

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'

const computer = createComputerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
  screenshotDelay: { quietMs: 60, pollMs: 20, maxMs: 400 },
  guardScreenshots: true,
})
```

1. The driver checks the screen every `pollMs` milliseconds.
2. After a change, the driver waits for `quietMs` milliseconds with identical PNG bytes. The first screenshot and calls that only request screenshots need just the quiet period. They can return the same image as the previous call.
3. At `maxMs`, the driver returns the last complete frame. If the first capture still has no result, the call fails with a timeout.

Use `settleScreenshot(capture, options)` for the same timing outside chat. Pass the previous frame as `options.seen`. The result includes the `frame` and an `idle` flag for an unchanged screen.

**With `guardScreenshots: true`, start with a full screenshot.** Before each mouse or keyboard call, the driver compares the live screen with the last full screenshot for that thread. If the screen changed, the action does not run. The model gets the screen as it is now and a note that the action did not run, so it can act again on what it sees.

- A color change of 2 levels or less per channel does not count as a change.
- `localComputer()` ignores changes in the macOS menu bar and the Windows taskbar, such as the clock. A click there gets the new screen and does not run.

**On a real desktop, use `guardScreenshots: 'target'`.** A desktop always has something that moves, such as a spinner or a text cursor. With `'target'`, a small change does not stop the call:

- A click, move or scroll does not run if the screen changed within 24 pixels of its point.
- No action runs if more than half of the screen changed, for example after a switch to another window.
- Keys and text run after a smaller change. The guard does not detect a small dialog that takes the keyboard focus.

[Predictive execution](./action-resolver#draft-from-one-command) uses `'target'` by default.

The check runs once per provider call. An OpenAI batch counts as one call. This option disables screenshot batching across Anthropic calls. For checks on each action, use a [control plan](./action-resolver#stream-a-plan-to-native-controls).

### One screenshot per turn

Claude can send several computer calls in one turn, for example a click on a field and then the text to type. Claude picks all of these actions before it sees a screenshot. A screenshot after each call adds time and input tokens, but the model does not use it in that turn.

By default, the calls of one turn share one screenshot:

- The last call that takes a screenshot waits `screenshotDelay`, then returns the screenshot.
- Each earlier call runs with no wait and returns this text:

```text
Done. A later action of this turn returns the screenshot. If that action fails, take a screenshot.
```

In the computer-use benchmark, a form with three actions in one turn takes 1.7 s. With `batchScreenshots: false`, it takes 2.7 s.

This needs `computerUse.middleware` in `chat({ middleware })`. OpenAI and Gemini each get a screenshot for every successful computer call.

The calls of a turn run with no wait between them. If your page changes after each action, for example a click that loads a new view, turn this off. Then each call waits and returns its own screenshot:

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'

const computerUse = createComputerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
  batchScreenshots: false,
})
```

If a call of the turn fails, the calls after it do not run, and the turn returns no screenshot. The same happens when a later call is declined or skipped. The model gets the error and can ask for a screenshot in the next turn.

### Order and failures

In one thread, actions run one at a time, in the order that the model calls them.

- A driver factory, like `playwrightComputer()`, gives each thread its own machine. Those threads can run at the same time.
- A driver that you pass in is one machine. Actions on that machine run one at a time, even from two threads.

If one action fails, the other actions of that model turn do not run. The model gets this result for each of them:

```text
Not executed: an earlier computer action in this turn failed.
```

The next model turn starts clean. The model sees the error and can try again.

### Limits

- **One server process.** The pages live in the memory of one process. If the next request of a thread goes to another server, the thread gets a new page there.
- **Time to approve.** If a person answers a safety check after `idleTimeout`, the page is already closed. The approved action then runs on a new page. Set `idleTimeout` above the time that a person takes to answer.

### Model support

The screenshot examples require a model with a native computer tool. The following limits apply to that tool. A [text planner](./action-resolver#choose-a-planner) can use any adapter that streams the required JSON as text.

- With a typed adapter, `chat()` rejects models that lack the computer tool.
- The [Anthropic adapter](../adapters/anthropic) picks the newest computer tool version that the model supports. If the model supports no version, the adapter throws an error.
- The [Gemini adapter](../adapters/gemini#computer-use) uses `geminiText`. It tells Gemini which screen is active and maps Gemini's coordinates to that screen.
- The [OpenAI adapter](../adapters/openai) uses the Responses API with `openaiText` to call the computer tool. The Chat Completions adapters throw an error, because that API has no computer tool.
