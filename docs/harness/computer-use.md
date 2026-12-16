---
title: Give your agent a computer
id: harness-computer-use
order: 8
description: "Let a harness agent use a web page. Each thread gets its own browser page. Store screenshots in the session and ask the user before approved tasks run."
keywords:
  - tanstack ai
  - harness
  - computer use
  - computerUse
  - browser agent
  - playwright
  - screenshots
---

Your agent must do a task on a web page that has no API, for example fill in a form or find a price. `computerUse()` gives the agent a screen, a mouse, and a keyboard. Each thread gets its own browser page. Each screenshot goes to the media store of the session, so the log stays small.

To use computer use in a `chat()` route with no harness, read [Computer Use](../computer-use/computer-use).

## 1. Add the plugin

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai @tanstack/ai-openai @tanstack/ai-harness @tanstack/ai-persistence @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
vue: @tanstack/ai @tanstack/ai-openai @tanstack/ai-harness @tanstack/ai-persistence @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
solid: @tanstack/ai @tanstack/ai-openai @tanstack/ai-harness @tanstack/ai-persistence @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
svelte: @tanstack/ai @tanstack/ai-openai @tanstack/ai-harness @tanstack/ai-persistence @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
preact: @tanstack/ai @tanstack/ai-openai @tanstack/ai-harness @tanstack/ai-persistence @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
angular: @tanstack/ai @tanstack/ai-openai @tanstack/ai-harness @tanstack/ai-persistence @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
octane: @tanstack/ai @tanstack/ai-openai @tanstack/ai-harness @tanstack/ai-persistence @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
vanilla: @tanstack/ai @tanstack/ai-openai @tanstack/ai-harness @tanstack/ai-persistence @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod

<!-- ::end:tabs -->

Then download Chromium one time:

```bash
npx playwright-core install chromium
```

Set `OPENAI_API_KEY` on the server. To use Anthropic, pass `anthropicText('claude-opus-5-5')` from `@tanstack/ai-anthropic` and set `ANTHROPIC_API_KEY`. For [Gemini](../adapters/gemini#computer-use), pass `geminiText('gemini-4-hydrogen')` from `@tanstack/ai-gemini` and set `GEMINI_API_KEY`.

```ts group=harness-computer-use
import { createHarnessHost, defineHarness } from '@tanstack/ai-harness'
import { permissions } from '@tanstack/ai-harness/plugins'
import { computerUse } from '@tanstack/ai-computer-use/harness'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'
import { openaiText } from '@tanstack/ai-openai'
import { memoryPersistence } from '@tanstack/ai-persistence'

// One time, outside `plugins`, so the sessions share one Chromium.
const browser = computerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
})

export const agent = defineHarness({
  name: 'acme/browser-agent',
  adapter: openaiText('gpt-6.3-astra'),
  plugins: () => [permissions(), browser],
})

const host = createHarnessHost({ persistence: memoryPersistence() })
const session = await host.open(agent, { threadId: 'browser-1' })
await session.send('Go to https://tanstack.com/ai and tell me the title of the page.')
```

- The model gets the `computer` tool. With it, the model clicks, types, scrolls, and takes screenshots.
- The model also gets the `navigate` tool when the driver can open a URL. `playwrightComputer()` can.
- Chromium starts on the first action. Each thread gets a new page, and the page opens `startUrl`.

To use a text model without a native computer tool, [restrict the agent to approved tasks](#restrict-the-agent-to-approved-tasks).

## 2. Answer a safety check

If the provider sends a [safety check](../computer-use/safety-checks), `permissions()` asks the user before the action runs. After the user approves the pending actions, resume the turn.

```ts group=harness-computer-use
// wait.message is, for example: Allow computer {"action":{"type":"click",...},"pending_safety_checks":[...]}?
const waits = session.snapshot().pendingWaits
await session.resolve({
  inputId: 'approve-1',
  resume: waits.map((wait) => ({
    interruptId: wait.waitId,
    status: 'resolved',
    payload: 'once',
  })),
})
await session.settled({ inputId: 'approve-1' })
```

- `once` runs the action. The model gets the screenshot, and the provider gets the acknowledged check.
- `always` runs the action too, but it saves no rule. The next safety check asks again.
- `reject` does not run the action. The model gets an error result.

Without a rule, actions that have no safety check run without a question. Some providers never send checks.

In the `plan` mode, the `computer` tool does not run. To ask before every action, add a rule: `permissions({ rules: [{ tool: 'computer', decision: 'ask' }] })`.

CAUTION: Keep `permissions()` in the plugins. Without it, an action with a safety check does not run. In the `bypass` mode, it runs with no question. See [Pick a mode](./permissions#pick-a-mode).

## 3. Choose how many screenshots the model sees

Each action returns a screenshot. The plugin stores it in the media store of the session. The transcript and the log keep a small `harness-media:` reference to each one.

The model gets only the 3 newest screenshots. An older screenshot goes to the model as a 1x1 image, so a long task does not send every old screenshot again. To change the number, set `keepScreenshots`:

```ts group=harness-computer-use
export const browserWithHistory = computerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
  keepScreenshots: 5,
})
```

The media store keeps every screenshot, so a client can still show all of them. To keep the files after a restart, give the host a blob store. See [Keep media across restarts](./media#keep-media-across-restarts).

## Restrict the agent to approved tasks

Pass the [planner and permissions options](../computer-use/action-resolver#give-chat-a-restricted-task) to `computerUse`. The plugin registers only `computer_plan`.

1. Include `permissions()` in the plugins. By default, it asks the user before each task. An `always` answer applies only to that request. Plan mode blocks the task.
2. Use `permissions(task, context)` on `computerUse` to check which task the host authorized for that thread.
3. Return `{ steps }` to require a specific sequence. For tasks where the next step depends on the page, supply `include`, `allow` and `verify`.

For example, this plugin lets the agent turn on one checkbox in a trusted form. The host still asks the user to approve the request.

```ts
import { computerUse } from '@tanstack/ai-computer-use/harness'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'
import type { ControlPlanner } from '@tanstack/ai-computer-use'

export function wrapPlugin(startUrl: string, planner: ControlPlanner) {
  return computerUse({
    driver: playwrightComputer({ startUrl, controls: { Wrap: 'checkbox' } }),
    planner,
    permissions(task) {
      if (task !== 'Turn on Wrap.') return
      return { steps: [{ type: 'select', name: 'Wrap', selected: true }] }
    },
  })
}
```

If middleware changes the task from "Read the name" to "Change the name", the harness refuses the call. The agent must request the new task in a separate call. The check ignores spaces at the start and end of the task.

If the harness has no permissions plugin, the task stops before the planner runs. A rejected task sends no controls to the planner.

## When the pages close

- All the sessions of a host that use the same `computerUse()` object share one Chromium.
- A thread that stays idle for `idleTimeout` loses its page. The default is 10 minutes. The next action of that thread opens a new page at `startUrl`.
- `host.close()` closes every page, then Chromium.
- The pages live in the memory of the host. When another host opens the thread, the thread gets a new page there.

The browser can open every address that your server can reach. See [Keep the browser away from private addresses](../computer-use/computer-use#keep-the-browser-away-from-private-addresses). To use a Linux desktop or your own computer, pass another driver from [Drivers](../computer-use/drivers).

## What you have now

Run the session from step 1. The model calls `navigate`, reads the screenshot, and answers with the title of the page. Your harness agent now uses a browser, and each screenshot is in the media store of the session.
