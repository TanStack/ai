---
title: TanDive - SkyDive with TanStack AI
id: tandive
description: "Build an open source SkyDive alternative. Give an AI agent commands in a local web app or terminal. Control macOS, Windows and a separate Chromium browser."
keywords:
  - TanDive
  - SkyDive
  - skydive oss
  - skydive free
  - open source skydive alternative
  - computer use agent
  - TanStack AI
  - desktop automation
  - accessibility
  - Playwright
  - CLI
---

Type **“Open Calculator and calculate 128 times 37. Leave the answer on screen.”** TanDive lets the model choose the controls and check the result. You give it a goal without writing a script for each app.

Run TanDive from a local web page or a terminal. Both use `computer.run()` with two targets.

- **Desktop** controls the machine that runs Node. It can use your signed-in Chrome window. On macOS and Windows, `accessibility: true` lets the model read control labels and act on them.
- **Browser** opens a separate Chromium window with its own cookies. The model can navigate, click and type. The page stays open between tasks.

**Watch the session.** The model can change files and send messages. Screenshots and control names can contain private data. Close sensitive windows before you start.

## 1. Run the local web app

TanDive is an open source SkyDive alternative. The code is free. This example uses a paid model through `openaiText`. To try a fixed task without a key, use the [draft demo](#try-a-fixed-task-for-free).

Use Node.js 24 on the computer you want to control. Keep the desktop unlocked.

- On macOS, install the Xcode Command Line Tools. Give your terminal **Accessibility** and **Screen Recording** access in System Settings.
- On Windows, the first accessibility request uses the .NET Framework 4.x C# compiler.

From the [TanStack AI repository](https://github.com/TanStack/ai), install the dependencies and Chromium.

```sh
pnpm install
pnpm --filter tandive... build
pnpm --filter tandive exec playwright-core install chromium
```

Put `OPENAI_API_KEY=your-key-here` in `examples/react/tandive/.env.local`. Keep the key out of the prompt. Start the local app.

```sh
pnpm --filter tandive web
```

1. Open the private link from the terminal on the same machine. Keep the link private. It grants control for this session.
2. Select **Browser**. Enter **“Go to tanstack.com/ai and find the Computer Use guide. Leave it open.”** Select **Run on browser**.
3. Select **Desktop**. Enter the Calculator task above and select **Run on desktop**. You have three seconds to switch windows. Check that Calculator shows **4736**.

Select **Stop** to cancel the task. Check for partial changes before you retry. Press **Ctrl+C** in the terminal to end the server session.

The [React form](https://github.com/TanStack/ai/blob/main/examples/react/tandive/src/commands.tsx) sends the task and target to a [local handler](https://github.com/TanStack/ai/blob/main/examples/react/tandive/commands.ts). Only the `web` command starts that handler. A hosted page cannot control a visitor's desktop this way.

## 2. Give the agent commands from a terminal

For the same prompt without a web server, run the following command from the repository root.

```sh
pnpm --filter tandive cli
```

Type a task after `desktop>`. To use an open app, bring it to the front during the three-second pause. Try these lines one at a time.

```text
Open a blank text editor and write a packing list for a weekend in Sarajevo. Leave it unsaved.
/browser
Go to tanstack.com/ai and find the installation instructions.
Copy the first install command from the current page into your reply.
/desktop
In the open editor, add a line for a phone charger.
/quit
```

Each task starts a new model conversation. The apps and browser page keep their state. Name the app or refer to what is on screen. To interrupt a run, focus the terminal and press **Ctrl+C**.

## 3. Build the agent in your own project

Start in a Node.js project with `"type": "module"` in `package.json`. Install the driver packages and the model adapter.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai @tanstack/ai-openai @tanstack/ai-computer-use @tanstack/ai-computer-local @tanstack/ai-computer-playwright @jitsi/robotjs playwright-core zod
vue: @tanstack/ai @tanstack/ai-openai @tanstack/ai-computer-use @tanstack/ai-computer-local @tanstack/ai-computer-playwright @jitsi/robotjs playwright-core zod
solid: @tanstack/ai @tanstack/ai-openai @tanstack/ai-computer-use @tanstack/ai-computer-local @tanstack/ai-computer-playwright @jitsi/robotjs playwright-core zod
svelte: @tanstack/ai @tanstack/ai-openai @tanstack/ai-computer-use @tanstack/ai-computer-local @tanstack/ai-computer-playwright @jitsi/robotjs playwright-core zod
preact: @tanstack/ai @tanstack/ai-openai @tanstack/ai-computer-use @tanstack/ai-computer-local @tanstack/ai-computer-playwright @jitsi/robotjs playwright-core zod
angular: @tanstack/ai @tanstack/ai-openai @tanstack/ai-computer-use @tanstack/ai-computer-local @tanstack/ai-computer-playwright @jitsi/robotjs playwright-core zod
vanilla: @tanstack/ai @tanstack/ai-openai @tanstack/ai-computer-use @tanstack/ai-computer-local @tanstack/ai-computer-playwright @jitsi/robotjs playwright-core zod
octane: @tanstack/ai @tanstack/ai-openai @tanstack/ai-computer-use @tanstack/ai-computer-local @tanstack/ai-computer-playwright @jitsi/robotjs playwright-core zod

<!-- ::end:tabs -->

```sh
npx playwright-core install chromium
```

Create `tandive.ts`. This is the [agent](https://github.com/TanStack/ai/blob/main/examples/react/tandive/agent.ts) behind both prompts. The local driver finds the foreground window. Playwright starts only on the first browser action.

```ts group=tandive
import { setTimeout as wait } from 'node:timers/promises'
import { localComputer } from '@tanstack/ai-computer-local'
import { playwrightAdapter } from '@tanstack/ai-computer-playwright'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { openaiText } from '@tanstack/ai-openai'

export function createTanDive() {
  const adapter = openaiText('gpt-6.3-astra')
  const computer = createComputerUse({
    driver: localComputer({
      accessibility: true,
      browser: playwrightAdapter({ launch: { headless: false } }),
    }),
    idleTimeout: false,
  })

  async function run(
    task: string,
    target: 'desktop' | 'browser',
    abortController: AbortController,
  ) {
    if (target === 'desktop') {
      await wait(3000, undefined, { signal: abortController.signal })
    }
    const { text, chunks } = await computer.run({
      adapter,
      target,
      task,
      threadId: 'tandive',
      abortController,
    })
    const paused = chunks.some(
      (c) => c.type === 'RUN_FINISHED' && c.outcome?.type === 'interrupt',
    )
    if (paused) return 'Stopped for approval. Check the screen.'
    return text || 'Check the screen.'
  }

  return { run, close: computer.close }
}
```

To run this code with [Gemini](../adapters/gemini#computer-use), install `@tanstack/ai-gemini`, set `GEMINI_API_KEY` and import `geminiText` from that package. Change the adapter line to `const adapter = geminiText('gemini-4-hydrogen')`. Keep the same desktop and browser setup.

`computer.run` connects the model to the tools, middleware and safety checks. If the provider requests approval, this example leaves the action on hold. To approve and resume in chat, follow [Safety checks](../computer-use/safety-checks).

## 4. Read one command at a time

Append this code to `tandive.ts`. The prompt waits for each task to finish before it accepts another one. The same `threadId` keeps the Chromium page open until you quit.

```ts group=tandive
import { createInterface } from 'node:readline/promises'

const agent = createTanDive()
const terminal = createInterface(process.stdin, process.stdout)
const abortController = new AbortController()
const { signal } = abortController
terminal.on('SIGINT', () => terminal.close())
terminal.on('close', () => abortController.abort())

let target: 'desktop' | 'browser' = 'desktop'
console.log('Watch your desktop. Ctrl+C stops TanDive.')
console.log('Enter a task or type /browser, /desktop or /quit.')

try {
  while (!signal.aborted) {
    try {
      const task = (await terminal.question(target + '> ', { signal })).trim()
      if (!task) continue
      if (task === '/quit') break
      if (task === '/browser' || task === '/desktop') {
        target = task === '/browser' ? 'browser' : 'desktop'
        continue
      }
      if (task.startsWith('/')) {
        console.log('Choose /browser, /desktop or /quit.')
        continue
      }
      if (target === 'desktop')
        console.log('Switch to your app in the next 3 seconds.')
      console.log(await agent.run(task, target, abortController))
    } catch (error) {
      if (signal.aborted) break
      console.error(error instanceof Error ? error.message : error)
    }
  }
} finally {
  terminal.close()
  await agent.close()
}
```

Set `OPENAI_API_KEY` in a private `.env.local` in your project. Start the prompt and try the Calculator task.

```sh
node --env-file=.env.local tandive.ts
```

## Try a fixed task for free

The React sandbox runs a separate draft demo. In the repository, start it with `pnpm --filter tandive dev`. Choose **Local** and select **Run task**. You can inspect each screenshot without giving a model access to your desktop.

<!-- ::client-example library=ai framework=react slug=tandive -->

[Open the complete TanDive example on GitHub](https://github.com/TanStack/ai/tree/main/examples/react/tandive)
