---
title: Computer Use Drivers
id: computer-use-drivers
order: 2
description: "Pick the machine that the model uses: a browser page for each thread with Playwright, a full Linux desktop for each thread in a sandbox, or your own computer."
keywords:
  - tanstack ai
  - computer use
  - driver
  - playwrightComputer
  - sandboxComputer
  - localComputer
  - playwrightAdapter
  - accessibility
  - playwright
  - e2b
  - daytona
  - linux desktop
  - sandbox
  - robotjs
  - local desktop
---

A driver is the surface the model controls. Pick a browser, a desktop, or a terminal.

A driver decides which machine the model uses. Change the driver, and the rest of your [computer use](./computer-use) code stays the same.

## Pick a driver

|                       | Playwright                                | Sandbox                                 | Your own computer                          |
| --------------------- | ----------------------------------------- | --------------------------------------- | ------------------------------------------ |
| **Machine**           | A browser page for each thread            | A Linux desktop sandbox for each thread | Your mouse, keyboard, and main screen      |
| **Environment**       | `browser`                                 | `linux`                                 | `windows`, `mac`, or `linux`               |
| **Runs on**           | Your server                               | Any sandbox provider                    | The machine that runs `chat()`             |
| **`navigate` tool**   | Yes                                       | No                                      | No                                         |
| **`zoom`**            | Yes                                       | No                                      | Yes                                        |
| **`cursor_position`** | No                                        | Yes                                     | Yes                                        |
| **Setup**             | `playwright-core`, then download Chromium | A provider and a desktop image          | `@jitsi/robotjs`, and permissions on macOS |

## Playwright

If the task stays inside a web page, use Playwright.

Install the packages:

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
vue: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
solid: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
svelte: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
preact: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
angular: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
vanilla: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod
octane: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-playwright playwright-core zod

<!-- ::end:tabs -->

Then download Chromium one time:

```bash
npx playwright-core install chromium
```

Then give `playwrightComputer()` to `createComputerUse`:

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'

const computerUse = createComputerUse({
  driver: playwrightComputer({
    startUrl: 'https://tanstack.com',
    display: { width: 1280, height: 800 },
  }),
})
```

`playwrightComputer()` takes these options. All of them are optional:

- `controls` maps exact accessible names to HTML roles for [named steps](#use-named-browser-controls).
- `startUrl`: the URL that each new page opens. Without it, the page stays blank.
- `display`: the viewport of each page in pixels. The default is 1280 x 800.
- `browser`: a Playwright `Browser` that makes the pages. `createComputerUse` never closes it.
- `launch`: the options for `chromium.launch()`. When you give `browser`, the factory ignores them.

Without `browser`, Chromium starts on the first action. `computerUse.close()` closes it.

The `back` and `forward` mouse buttons go back and forward in the page history.

Do you already have a Playwright page, for example in a test? See [Share one page](#share-one-page).

### Use named browser controls

Give `controls` to `playwrightComputer` or `createPlaywrightComputerDriver`. You can then call `runPlan` with [typed steps](./action-resolver#stream-a-plan-to-native-controls). You need no model or API key for a fixed task.

This example fills a local form. The runner checks that the field starts empty and ends with the exact text.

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

- Use `textbox` for a `textarea` or a text, email, URL or telephone input. Your app can read the field value. Password fields are unavailable.
- Use `button` for a `button` element. A `press` step needs a check for the result. The button can contain an icon with `role="img"`. A nested control or an icon with `tabindex` blocks the press.
- Use `checkbox` or `radio` for the matching input type. A radio button can only be selected.

Each name must identify one element of that role. The driver keeps the original elements and rechecks the listed controls before each action. If the page replaces an element, start a new session after you check the page.

**The list applies only to plans.** To keep chat from using the mouse or keyboard directly, [restrict the agent to approved tasks](./action-resolver#give-chat-a-restricted-task).

## Linux desktop in a sandbox

If the model must use any app on a Linux desktop, use a sandbox. Each thread gets its own desktop, away from your server. The driver works with every [sandbox provider](../sandbox/overview): E2B, Daytona, Docker, and the others.

Install the packages. This example uses E2B:

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-computer-use @tanstack/ai-computer-sandbox @tanstack/ai-sandbox @tanstack/ai-sandbox-e2b zod
vue: @tanstack/ai-computer-use @tanstack/ai-computer-sandbox @tanstack/ai-sandbox @tanstack/ai-sandbox-e2b zod
solid: @tanstack/ai-computer-use @tanstack/ai-computer-sandbox @tanstack/ai-sandbox @tanstack/ai-sandbox-e2b zod
svelte: @tanstack/ai-computer-use @tanstack/ai-computer-sandbox @tanstack/ai-sandbox @tanstack/ai-sandbox-e2b zod
preact: @tanstack/ai-computer-use @tanstack/ai-computer-sandbox @tanstack/ai-sandbox @tanstack/ai-sandbox-e2b zod
angular: @tanstack/ai-computer-use @tanstack/ai-computer-sandbox @tanstack/ai-sandbox @tanstack/ai-sandbox-e2b zod
vanilla: @tanstack/ai-computer-use @tanstack/ai-computer-sandbox @tanstack/ai-sandbox @tanstack/ai-sandbox-e2b zod
octane: @tanstack/ai-computer-use @tanstack/ai-computer-sandbox @tanstack/ai-sandbox @tanstack/ai-sandbox-e2b zod

<!-- ::end:tabs -->

Then do these steps:

1. Set `E2B_API_KEY` in your server environment.
2. Give `sandboxComputer()` a provider that makes desktop sandboxes. The E2B `desktop` template is one.

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { sandboxComputer } from '@tanstack/ai-computer-sandbox'
import { e2bSandbox } from '@tanstack/ai-sandbox-e2b'

const computerUse = createComputerUse({
  driver: sandboxComputer({
    provider: e2bSandbox({ template: 'desktop', timeoutMs: 60 * 60_000 }),
  }),
})
```

> [!WARNING]
> Set the provider timeout above `idleTimeout` plus the longest time that one thread stays in use. E2B kills a sandbox at its `timeoutMs`, also when the thread is busy.

`sandboxComputer()` takes these options:

- `provider`: the sandbox provider. It makes one sandbox for each thread.
- `display`: the screen size of each desktop in pixels. The default is 1024 x 768.
- `persist`: keep the state of each thread after the thread closes or goes idle. Set one or both:
  - `reconnect`: keep the desktop of each thread and reconnect to it later. See [Keep the desktop for later](#keep-the-desktop-for-later).
  - `snapshots`: save the files of a folder, and restore them into the next new sandbox of the thread. See [Restore files into a new sandbox](#restore-files-into-a-new-sandbox).

How the sandbox driver behaves:

- There is no `navigate` tool, because a desktop has no address. The model opens the browser on the desktop.
- When a thread closes or goes idle, `createComputerUse` destroys its sandbox, unless you set `persist.reconnect`. With `persist.snapshots`, the driver saves the files first.
- One scroll step is 100 pixels.
- The driver quotes every key name and all typed text before they go to the shell.

### The sandbox image

The image must have these tools:

- `xdotool` and `xdpyinfo`.
- `scrot`. Without it, the driver takes screenshots with ImageMagick `import`, but they do not show the mouse pointer.

When no X display runs, the driver starts one with `Xvfb`. If the image has `startxfce4`, the driver also starts it.

The E2B `desktop` template has all of these. For Docker, Daytona, and the other providers, use an image with the tools. On Debian or Ubuntu:

```dockerfile
RUN apt-get update && apt-get install -y xvfb xdotool scrot x11-utils
```

If a tool is missing, the driver throws an error with its name.

### Keep the desktop for later

Give `sandboxComputer()` a `persist.reconnect` store. A user who comes back to a thread a day later gets the same desktop, for example with the browser still signed in.

1. Store one sandbox id for each thread, next to your threads.
2. Set the provider to pause the sandbox, not to kill it. With E2B, use `onTimeout: 'pause'`.

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { sandboxComputer } from '@tanstack/ai-computer-sandbox'
import { e2bSandbox } from '@tanstack/ai-sandbox-e2b'

declare const db: {
  getSandboxId: (threadId: string) => Promise<string | undefined>
  setSandboxId: (threadId: string, sandboxId: string) => Promise<void>
}

const computerUse = createComputerUse({
  driver: sandboxComputer({
    provider: e2bSandbox({
      template: 'desktop',
      timeoutMs: 15 * 60_000,
      onTimeout: 'pause',
    }),
    persist: {
      reconnect: {
        get: (threadId) => db.getSandboxId(threadId),
        set: (threadId, sandboxId) => db.setSandboxId(threadId, sandboxId),
      },
    },
  }),
})
```

With `persist.reconnect`, the driver works like this:

- The first call of a thread creates a sandbox and stores its id.
- A later call reconnects to that sandbox with `provider.resume`. If the sandbox is gone, the driver creates a new one and stores the new id.
- The driver never destroys a kept sandbox. The provider timeout pauses or removes it.
- If the setup of a reconnected sandbox fails, the driver keeps the sandbox and throws the error. The next call tries again.

What each provider keeps:

- E2B with `onTimeout: 'pause'` keeps the memory and the disk. Open apps come back as they were.
- Docker keeps the container. A stopped container starts again with its disk, and the driver starts the display again.

> [!WARNING]
> A kept desktop holds what the user did in it, like signed-in browser sessions. Delete the sandbox when the user deletes the thread.

### Restore files into a new sandbox

Give `sandboxComputer()` a `persist.snapshots` option. The driver saves the files of one folder, like the browser profile. When the sandbox of a thread is gone, the next new sandbox gets those files, so the browser is still signed in. This works with every provider, also when its disk does not last, like Cloudflare.

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { sandboxComputer } from '@tanstack/ai-computer-sandbox'
import { memorySandboxSnapshots } from '@tanstack/ai-sandbox'
import { e2bSandbox } from '@tanstack/ai-sandbox-e2b'
import type { SandboxHandle } from '@tanstack/ai-sandbox'

async function run(sandbox: SandboxHandle, command: string) {
  const result = await sandbox.process.exec(command)
  if (result.exitCode !== 0) throw new Error(result.stderr)
}

const computerUse = createComputerUse({
  driver: sandboxComputer({
    provider: e2bSandbox({ template: 'my-desktop' }),
    persist: {
      snapshots: {
        store: await memorySandboxSnapshots(),
        root: '/home/user/browser-profile',
        // Skip the caches. They are large, and the browser makes them again.
        policy: { exclude: (path) => path.includes('Cache') },
        // The browser writes its profile all the time. Close it cleanly during
        // a save. A kill signal can stop it before it writes its cookies.
        before: (sandbox) => run(sandbox, 'stop-browser'),
        after: (sandbox) => run(sandbox, 'start-browser'),
      },
    },
  }),
})
```

With `persist.snapshots`, the driver works like this:

- When a thread closes or goes idle, the driver runs `before`, saves the files under `root`, then runs `after`.
- When the driver creates a new sandbox for a thread with a saved snapshot, it runs `before`, restores the files, then runs `after`.
- A sandbox that the driver reconnects to with `persist.reconnect` keeps its own files. The driver restores into it only when its disk is empty, like a Cloudflare sandbox after a restart.
- Each save becomes the newest checkpoint of the thread. Use these stores only for computers.

To save at a moment that you must keep, like right after a sign-in, call `saveComputerSnapshot({ sandbox, threadId, snapshots })`. `snapshots` takes the same options as `persist.snapshots`. The [sign-in tutorial](../tutorials/computer-use-login) does this.

`memorySandboxSnapshots()` keeps the files in memory, so they are lost when the server stops. For a user who comes back the next day, build the stores with `createSandboxSnapshots` on your database.

> [!WARNING]
> A snapshot of a browser profile holds its session cookies. A person with the cookies can use the signed-in accounts. Keep the blob store secret, and encrypt it in production.

Do you already have a desktop sandbox? See [Share one sandbox](#share-one-sandbox).

## Your own computer

If the model must use the apps on the machine that runs `chat()`, use `localComputer()`. The model moves your real mouse, presses your real keys, and reads your main screen.

> [!WARNING]
> Watch the model while it uses your computer. It can do what you can do there: read files, send messages, and delete data. If you cannot watch it, use a [sandbox](#linux-desktop-in-a-sandbox) or a VM.

Install the packages:

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-local @jitsi/robotjs zod
vue: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-local @jitsi/robotjs zod
solid: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-local @jitsi/robotjs zod
svelte: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-local @jitsi/robotjs zod
preact: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-local @jitsi/robotjs zod
angular: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-local @jitsi/robotjs zod
vanilla: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-local @jitsi/robotjs zod
octane: @tanstack/ai @tanstack/ai-computer-use @tanstack/ai-computer-local @jitsi/robotjs zod

<!-- ::end:tabs -->

`@jitsi/robotjs` has prebuilt binaries for Windows, macOS, and Linux. If pnpm asks to allow its install script, you can deny it.

Then do these steps:

1. On macOS, open System Settings > Privacy & Security. Give the Accessibility and Screen Recording permissions to the app that runs Node, for example your terminal.
2. On Linux, use an X11 session. Wayland is not supported.
3. Give `localComputer()` to `createComputerUse`:

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { localComputer } from '@tanstack/ai-computer-local'

const computerUse = createComputerUse({
  driver: localComputer(),
})
```

### Use more than one monitor

`localComputer()` captures only the main display. Put the target app on that display. On macOS and Windows:

- If the foreground window is on another monitor, the driver reads no controls from it. The model then uses screenshots.
- If the element that gets keys is on another monitor, `type` fails. The model must click the target window first. Key presses still work, because shortcuts such as Command+Space and the Windows key are system-wide.
- If the driver cannot tell where the keys go, `type` works as usual. With `accessibility: false`, the driver does not check.

On Windows, the driver compiles a small helper with `csc.exe` from the .NET Framework 4.x. If the helper does not compile or start, the driver logs one warning with the reason and uses screenshots only.

### Keep the desktop ready during a task

On macOS and Windows, `localComputer()` keeps the desktop ready while the model works. The first screenshot or control read starts it:

- The driver checks the foreground controls every 300 ms. Checks pause while a plan owns the window.
- On macOS 14 or later, ScreenCaptureKit streams the screen. A screenshot waits until two frames match, so the model does not see an animation half done. Zoom still captures a region at full resolution.
- The control checks stop after 60 seconds without a control read or a screenshot. The stream stops after 10 seconds without a screenshot. macOS shows its recording indicator while the stream runs.

`createComputerUse` calls `driver.warmup?.()` when you create it, so the first command can use warm controls. Set `realtime: false` to capture each screenshot on demand.

```ts
import { localComputer } from '@tanstack/ai-computer-local'

const driver = localComputer({
  allowMenu: (path) =>
    path.length === 2 && path[0] === 'File' && path[1] === 'Page Setup',
})

try {
  await driver.screenshot()
} finally {
  await driver.close?.()
}
```

Pass this driver to `createComputerUse` to give the model the `select_menu` tool. It follows a path of 2 to 8 labels. The host must return `true` for that path. If a label is missing or ambiguous, check the screen before you retry. This permission only limits the menu tool. The model can still use the mouse and keyboard.

Call `driver.close?.()` to stop the stream and the checks at once. The caller owns a shared driver. Closing the computer session alone leaves that driver open.

### Local driver settings

- `accessibility` is on by default. The model can use controls and read text in the foreground window on macOS and Windows. Set `{ readText: false }` to skip static text and field values, or `false` to use only screenshots.
- `browser` accepts a [separate browser](#run-desktop-and-browser-tasks) for web tasks.
- `controls` takes a session or [targets for both platforms](#choose-controls-for-macos-and-windows).
- `display`: the size of the screenshots that the model sees. The driver scales each screenshot down to this size, and scales each click up to the screen. The default is your screen size, scaled down to fit in 1280 x 800. Keep the aspect ratio of your screen.
- `robot`: the object that moves the mouse and presses the keys. The default is `@jitsi/robotjs`. A test can give a fake with the same methods. On macOS, the driver uses `keyTap` when available to send shortcuts like Command+A with the modifier held.

Your computer is one machine:

- Every thread shares it, so it serves one conversation at a time.
- The model sees only the main screen.
- On the desktop, the model uses the browser window and address bar like any other app.
- There are no `back` and `forward` mouse buttons.

### Run desktop and browser tasks

Use `computer.run()` to give a model one task. For both targets, install the [Playwright packages and Chromium](#playwright) alongside the local driver. Install `@tanstack/ai-openai` and set `OPENAI_API_KEY`. To use your desktop from a chat, follow [TanDive](../tutorials/tandive).

```ts
import { openaiText } from '@tanstack/ai-openai'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { localComputer } from '@tanstack/ai-computer-local'
import { playwrightAdapter } from '@tanstack/ai-computer-playwright'

export async function inspect() {
  const adapter = openaiText('gpt-6-luna')
  const fallbackAdapter = openaiText('gpt-6.3-astra')
  const computer = createComputerUse({
    driver: localComputer({ browser: playwrightAdapter() }),
  })

  try {
    const desktop = await computer.run({
      adapter,
      fallbackAdapter,
      task: 'List the buttons in the front window. Leave them untouched.',
    })
    const web = await computer.run({
      adapter,
      fallbackAdapter,
      target: 'browser',
      task: 'Open https://tanstack.com and report the page title.',
    })
    return [desktop.text, web.text]
  } finally {
    await computer.close()
  }
}
```

- **Desktop** is the default for `localComputer`. Use it for an existing Chrome window with your own sign-in. The model can use your whole desktop.
- **Browser** opens a separate Chromium context on the first tool call. It has its own cookies. Only this target gets `navigate`. Its screenshots and clicks stay in that context.
- To keep the same page across calls, pass the same `threadId` to `run` or `runPlan`. Without a thread ID, `run` closes its page after the task.
- To tune the [reasoning effort](../chat/reasoning), set `reasoning` for the first adapter and `fallbackReasoning` for the fallback. Choose levels each model supports.
- If the first model request fails, `run` can retry once with `fallbackAdapter` after the automatic control read. A model tool call stops retries. You can omit it. A failed browser task never switches to the desktop.

`playwrightAdapter()` accepts the same options as `playwrightComputer()`. For [named browser controls](#use-named-browser-controls), pass `controls` to the adapter and set `target: 'browser'` on `runPlan` or a predictive task.

### Choose tools from the available controls

For a trusted desktop and a separate browser, configure [predictive execution](./action-resolver#draft-from-one-command) once. Pass a fast text adapter as `planner` and a second text adapter as `fallback` for one repair attempt. The adapter you pass to `run` handles screen actions.

```ts
import type { AnyTextAdapter } from '@tanstack/ai'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { localComputer } from '@tanstack/ai-computer-local'
import { playwrightAdapter } from '@tanstack/ai-computer-playwright'

export function createAgent(planner: AnyTextAdapter, fallback: AnyTextAdapter) {
  return createComputerUse({
    driver: localComputer({
      browser: playwrightAdapter({ controls: { Title: 'textbox' } }),
    }),
    execution: { strategy: 'predictive', planner, fallback },
  })
}
```

- On the desktop, the planner can fill blank fields through macOS or Windows accessibility. On a browser page with a **Title** textbox, it can fill and verify that field through Playwright.
- A custom driver can provide `openControls()` for a fresh session or `controls` for a session it owns. The runner closes only sessions it opens. A factory can set `capabilities.controls` to `false` to skip planning.
- Without controls, the chat adapter gets a screenshot. Use an adapter that supports computer use. Predictive execution sets [`guardScreenshots: 'target'`](./computer-use#wait-for-a-stable-screen) by default.
- To skip planning for one task, pass `strategy: 'standard'` to `computer.run()`. The next task uses the configured strategy. A custom `execution.allow` policy prevents this override and keeps screen tools unavailable.

### Let the model switch between your desktop and a browser

Add `browser: playwrightAdapter()` to `localComputer`. Register the same tools, middleware and interrupt with `chat`. Use a [compatible model](./computer-use#model-support).

```ts
import { chat, maxIterations } from '@tanstack/ai'
import { localComputer } from '@tanstack/ai-computer-local'
import { playwrightAdapter } from '@tanstack/ai-computer-playwright'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { openaiText } from '@tanstack/ai-openai'

const computer = createComputerUse({
  driver: localComputer({ browser: playwrightAdapter() }),
})

export function run(task: string, threadId: string) {
  return chat({
    adapter: openaiText('gpt-6.3-astra'),
    messages: [{ role: 'user', content: task }],
    threadId,
    tools: computer.tools,
    middleware: [computer.middleware],
    interrupts: [computer.interrupt],
    agentLoopStrategy: maxIterations(15),
  })
}
```

Try “Open tanstack.com/ai in the separate browser. Put the page title in a new desktop text document. Leave it unsaved.”

The model calls `switch_computer` alone and gets a screenshot. The next turn uses that screen's dimensions and tools. The browser offers `navigate`. On macOS and Windows, the desktop offers `accessibility`. If a switch fails, the model must choose a screen again.

**This gives the model access to both screens.** To limit a task to the separate browser, use `computer.run({ target: 'browser', adapter, task })`. For browser-only chat, [use a Playwright driver](./computer-use#2-give-the-model-a-browser).

Reuse the computer across requests. Call `await computer.close(threadId)` when the conversation ends. Call `await computer.close()` at shutdown.

### Use the foreground window

By default, `computer.run()` reads the front window on macOS and Windows before the first model request. On macOS, a focused web dialog limits the scan to that dialog.

To start with an image, pass `initialObservation: 'screenshot'` to `run`. To skip the initial read, pass `initialObservation: false`. A custom `actionResolver` takes precedence. The restricted planner keeps its own permission checks.

In `chat()`, the model can call `accessibility` to observe the front window. Each action returns fresh controls. A new observation can follow a switch to another window. Old control IDs expire.

- The model sees control names, roles, available actions, static text and which fields are empty. Names, text and screenshots can contain private information.
- For a window you do not trust, set `accessibility: { readText: false }`. The model then sees no static text or field state. The driver needs field values for local [step checks](./action-resolver#stream-a-plan-to-native-controls).
- The `fill_fields` action accepts up to eight distinct empty fields from one observation. The driver checks each edit. If the form changes unexpectedly, check for partial edits before you retry.
- If no controls are available, the model can use screenshots and input. On Linux, only the desktop tools are available. A plan returns `unavailable`.
- To restrict the model to approved steps, use [a planner with permissions](./action-resolver#give-chat-a-restricted-task). This mode exposes only `computer_plan`.

### Choose controls for macOS and Windows

For a specific app or document, pass both targets in `controls`. This setting takes precedence over `accessibility`. The machine running Node selects its own entry. You can ship one configuration without checking the operating system yourself.

If the driver fails to list windows or you cancel the lookup, the next observation tries again. Once the driver gets the list, it runs your selector only once, even if no window matches.

This example uses the foreground Chrome window. Pass a trusted URL from your app. Turn on `readText` only when the user allows the app to read fields on that page.

```ts
import { localComputer } from '@tanstack/ai-computer-local'
import type { PlatformControls } from '@tanstack/ai-computer-local'

export function editor(url: string) {
  const controls = {
    mac(apps) {
      const app = apps.find((a) => a.frontmost && a.bundleId === 'com.google.Chrome')
      if (app) return { pid: app.pid, document: url, readText: true }
    },
    windows(apps) {
      const app = apps.find((a) => a.frontmost && a.name === 'chrome')
      if (app) return { pid: app.pid, hwnd: app.hwnd, url, readText: true }
    },
  } satisfies PlatformControls

  return localComputer({ controls })
}
```

Already know the targets? Each entry also accepts native options or a session from [`macControls`](#read-controls-in-one-mac-window) or [`windowsControls`](#choose-one-window-on-windows). You can still pass a single session directly.

- If the platform has no entry or the selector finds no match, `runPlan` returns `unavailable`. It never tries the other platform.
- A session stays with the chosen window. To choose another one, close the session and create a new driver.
- Call `driver.controls?.close()` in `finally`. You own the shared desktop session. `computer.close()` closes the resources that the computer created.

Use [typed steps](./action-resolver#stream-a-plan-to-native-controls) for actions on the selected controls. Screenshots and pointer actions still use the main display.

## Use it in chat

With every driver, `createComputerUse` gives `tools`, `middleware`, and `interrupt`. Give them to `chat()` with the thread ID and a [compatible adapter](./computer-use#model-support).

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import type { ModelMessage } from '@tanstack/ai'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { sandboxComputer } from '@tanstack/ai-computer-sandbox'
import { e2bSandbox } from '@tanstack/ai-sandbox-e2b'

declare const messages: Array<ModelMessage>
declare const threadId: string

const computerUse = createComputerUse({
  driver: sandboxComputer({
    provider: e2bSandbox({ template: 'desktop', timeoutMs: 60 * 60_000 }),
  }),
})

const stream = chat({
  adapter: openaiText('gpt-6.3-astra'),
  messages,
  threadId,
  tools: computerUse.tools,
  middleware: [computerUse.middleware],
  interrupts: [computerUse.interrupt],
})
```

The model now uses a browser page or a full Linux desktop for each thread, or your own computer. For a machine that no driver controls, write a [custom driver](./custom-driver).

## Advanced

### Share one page

You already have a Playwright page, for example in a test. Give it to `createPlaywrightComputerDriver`. Use the Playwright package that your app already has.

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { createPlaywrightComputerDriver } from '@tanstack/ai-computer-playwright'
import type { PlaywrightPageLike } from '@tanstack/ai-computer-playwright'

// Your Playwright page. It must have a viewport size.
declare const page: PlaywrightPageLike

const computerUse = createComputerUse({
  driver: createPlaywrightComputerDriver({ page }),
})
```

- Every thread shares this page, so it serves one conversation at a time.
- The page must have a viewport size. If it has none, the driver throws an error.
- The driver reads the viewport size one time, when you create it.
- A page from `playwright`, `playwright-core`, or `@playwright/test` works.

Your app owns this page. `createComputerUse` never closes it.

### Watch a Chromium page for changes

Use `watchBrowserFrames` to receive PNG frames as Chromium paints the page. For example, keep the latest frame while the model decides what to do.

```ts
import { watchBrowserFrames } from '@tanstack/ai-computer-playwright'
import type { Page } from 'playwright-core'

export function watchPage(page: Page, signal: AbortSignal) {
  let latest: Uint8Array | undefined
  const done = watchBrowserFrames({
    page,
    signal,
    onFrame(png) {
      latest = png
    },
  })
  return { read: () => latest, done }
}
```

1. Pass the page and an `AbortController` signal to `watchPage`.
2. Call `read()` for the latest frame. Before the first frame, it returns `undefined`.
3. Before a click, [check the target on a fresh screenshot](./action-resolver#check-the-page-again-before-a-click).
4. To stop, call `abort()` on the controller. Await `done` to release the Chromium session.

A static page can stay silent. If the page closes during the stream, `done` rejects.

### Find a named control

Choose a helper for your target.

- For a Chromium page, use `findBrowserControl`.
- For a Mac app, pass its process ID to `findMacControl`.
- On [Windows](#choose-one-window-on-windows), pass both `pid` and `hwnd` to `findWindowsControl`.

Each helper looks up one enabled control by role and exact accessible name. It checks the point and returns driver coordinates. The helper never clicks.

In Chromium, a button can wrap its label in a `<span>`. The lookup follows the label back to the button. It rejects a nested link or an overlay at the same point.

Use the point to highlight the control on a screenshot. If a window moves after the lookup, a click at that point can reach a different app. `guardScreenshots` compares pixels. It cannot tell which control will receive the click.

To press a specific desktop button, use [a native plan](./action-resolver#stream-a-plan-to-native-controls) with `macControls` or `windowsControls`. The helper checks the control again before the press.

On macOS, find the Preview button in the app the user chose.

```ts
import { findMacControl, localComputer } from '@tanstack/ai-computer-local'

export function previewPointOnMac(pid: number, signal: AbortSignal) {
  return findMacControl({
    pid,
    display: localComputer().display,
    role: 'AXButton',
    name: 'Preview',
    signal,
  })
}
```

On macOS, install the Xcode Command Line Tools and grant Accessibility access to the app that runs Node. The first lookup compiles a Swift helper in a temporary directory. Later calls in the same process reuse it. The helper searches up to 1,000 elements in the app's first window on the main display.

For Chromium, pass the same page that you gave to `createPlaywrightComputerDriver`.

```ts
import { findBrowserControl } from '@tanstack/ai-computer-playwright'
import type { Page } from 'playwright-core'

export function previewPoint(page: Page, signal: AbortSignal) {
  return findBrowserControl({ page, role: 'button', name: 'Preview', signal })
}
```

If the helper cannot find one visible match, it returns `undefined`. An unavailable accessibility tree also returns `undefined`. For visual instructions such as "click the green button", use a screenshot.

The helpers keep the tree local. A computer tool call still returns a screenshot to the model.

### Read controls in one Mac window

On macOS 14 and later, `localComputer()` uses ScreenCaptureKit for screenshots and zoom. The first capture compiles the same Swift helper as the accessibility controls. If the helper cannot compile, the driver uses robotjs screenshots and no controls. A custom `robot` still supplies its own screenshots.

Use `macControls({ pid })` to list controls in the focused window of the foreground app. The first observation pins the session to that window. Each session reuses one Swift process.

1. Install the Xcode Command Line Tools.
2. Grant Accessibility access to the app that runs Node.
3. Bring the target window to the front. Call `listControls` with a bundle ID that your app trusts.

`listMacApplications()` returns the name, bundle ID, process ID and foreground status of each running Mac app. Keep this list in your app. Only pass the selected process ID to `macControls`.

```ts
import { listMacApplications, macControls } from '@tanstack/ai-computer-local'

export async function listControls(bundleId: string) {
  const apps = await listMacApplications()
  const app = apps.find((a) => a.frontmost && a.bundleId === bundleId)
  if (!app) return
  const session = macControls({ pid: app.pid })
  try {
    return await session.observe()
  } finally {
    session.close()
  }
}
```

Each control has an ID, a role, a name, a focus state and a list of actions. IDs apply only to this session. The helper skips secure text fields. By default, it omits text values. Names can still contain private information.

- To restrict access to a document, pass its exact `AXDocument` URL in `document`.
- To read field values and static text, set `readText: true`. Only use this option in a trusted window.
- To [run a plan](./action-resolver#stream-a-plan-to-native-controls), pass the open session to `localComputer({ controls: session })`.

Before each action, the Mac helper reads the controls in the window again. If the list or the recorded state of a control differs, the plan stops with `changed`. For example, an edit to an observed draft field during approval stops a press on Save.

The helper also checks the target and the hit point. A hit on a passive label inside a button can reach that button. A nested link or an unrelated overlay blocks the press. For text edits and selection changes, it waits up to 400 ms for the expected state.

**Keep irreversible submissions outside the plan.** The app can still change between the last check and the press. Use an app operation that checks the approved data as it saves, or let the user submit the form.

Check the actions on the focused field before you request `insert`. In Chromium, the helper can write directly to a plain text area that is empty or has all its text selected. It sends no keystrokes. A partial selection or a rich text editor can leave `insert` unavailable.

Use `fill` only when you intend to replace the whole value. A rich text editor can display the text without updating the app. Use `verifyStep` to check the result, such as whether the app enabled the Save button.

Only a focused text field with the `AXConfirm` action supports `confirm`. This action can submit a form. Check the field value in `allow` before you permit it. Use `verifyStep` to check the result in the app.

If the app omits `AXValue` for static text, `readText: true` lets the helper read `AXDescription`.

The helper supports the main display. It stops at 1,000 elements or 256 controls. If the window loses focus or the helper cannot read it, an observation can return `undefined`. Close the session before you choose another window.

### Choose one window on Windows

Call `listWindowsApplications()` to let the user choose a visible window. Each entry has a process name (`name`), process ID (`pid`), window handle (`hwnd`) and foreground status (`frontmost`). Keep the list in your app. One process can own several windows.

1. Bring the chosen window to the front on the main display.
2. Pass both IDs from that entry to `windowsControls`. For a web page, pass the exact URL you trust.
3. Call `observe()` to read the controls. The first observation binds the session to that window.

```ts
import {
  listWindowsApplications,
  windowsControls,
} from '@tanstack/ai-computer-local'

export async function readPage(pid: number, hwnd: number, url: string) {
  const apps = await listWindowsApplications()
  const chosen = apps.find((app) => app.pid === pid && app.hwnd === hwnd)
  if (!chosen?.frontmost) return
  const session = windowsControls({ pid, hwnd, url })
  try {
    return await session.observe()
  } finally {
    session.close()
  }
}
```

The helper uses Windows UI Automation. The first call compiles it with the .NET Framework 4.x C# compiler. Later calls in the same Node process reuse it.

- For Chrome, Chromium or a supplied `url`, the helper requires one visible top-level document. It excludes browser controls and nested documents. After navigation, check the destination and start a new session.
- On web pages, the helper checks the center of the control twice after an initial read. If either check finds a different control, the helper stops.
- The helper skips password fields. Only set `readText: true` in a trusted window to include field values and static text. Even with the default settings, names can contain private data.
- If the window loses focus or the scan exceeds 1,000 elements or 256 controls, `observe()` returns `undefined`. Stop the plan.

To [run a plan](./action-resolver#stream-a-plan-to-native-controls), pass the open session to `localComputer({ controls: session })`. Close it in `finally`. The window limit applies only to native controls. Screenshots and mouse or keyboard actions still use your desktop.

Before each action, the Windows helper checks the observed controls again. If the set of controls or their recorded state differs, `runPlan` stops with `changed`.

The helper checks the value of each observed `Edit` control even with `readText` off. If a field lacks `ValuePattern` or returns a null value, the helper skips it. An edit to a field that both scans skip cannot block a press on Save.

**Keep irreversible submissions outside the plan.** The form can still change between the last check and the press. Let the user submit it or have the app check the approved values as it saves.

### Share one sandbox

You already have a desktop sandbox. Give it to `createSandboxComputerDriver`:

```ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { createSandboxComputerDriver } from '@tanstack/ai-computer-sandbox'
import { e2bSandbox } from '@tanstack/ai-sandbox-e2b'

const sandbox = await e2bSandbox({ template: 'desktop' }).create({})

const computerUse = createComputerUse({
  driver: await createSandboxComputerDriver({ sandbox }),
})
```

- Every thread shares this sandbox, so it serves one conversation at a time.
- `createSandboxComputerDriver` is async. It starts the desktop if needed, and reads the screen size one time.

Your app owns this sandbox. `createComputerUse` never destroys it. When you are done, call `await sandbox.destroy()`.

### `zoom` and `cursor_position` on Anthropic

The Anthropic adapter turns on `zoom` and `cursor_position` only on the computer tool versions that have those flags:

- `computer_toolset_20260801` turns on both when the driver has the method.
- `computer_20251124` turns on `zoom` only, and only when the driver has `zoom`.
- `computer_20250124` turns on neither.
