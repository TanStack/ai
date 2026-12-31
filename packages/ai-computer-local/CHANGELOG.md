# @tanstack/ai-computer-local

## 1.1.0

### Minor Changes

- [#2540](https://github.com/TanStack/ai/pull/2540) [`f0f28cf`](https://github.com/TanStack/ai/commit/f0f28cf2df5e4f2c8805e8122d8ddfc40507fa0d) - Use `findWindowsControl`, `findMacControl` or `findBrowserControl` to find one enabled control by role and accessible name. The helpers check the click point and return driver coordinates. If they cannot identify the target, they return `undefined`.

  Use `playwrightAdapter()` as the `browser` option on `localComputer` to run web tasks in a separate Playwright context.

  Give `playwrightComputer` or `createPlaywrightComputerDriver` a `controls` map of accessible names to HTML roles. Use `runPlan` to fill fields, press buttons and select options. The driver checks the original elements again before it acts.

  Use `watchBrowserFrames` to receive PNG frames from a Chromium page. Abort the stream to release its session.

- [#2540](https://github.com/TanStack/ai/pull/2540) [`f0f28cf`](https://github.com/TanStack/ai/commit/f0f28cf2df5e4f2c8805e8122d8ddfc40507fa0d) - `localComputer()` now reads the controls and text of the foreground window on macOS and Windows by default. A planner can act without a screenshot. Set `accessibility: { readText: false }` to skip static text and field values, or `accessibility: false` to use only screenshots. If the native helper cannot start, the driver uses robotjs screenshots and no controls.

  `realtime` is now on by default. Control checks start when `createComputerUse` is created or on the first read, and stop after 60 seconds idle. The macOS screen stream starts on the first screenshot and stops after 10 seconds without one. A stream screenshot waits until two frames match. Set `realtime: false` to capture each screenshot on demand.

  On macOS, the menu bar is a volatile region, so a clock tick no longer fails the screenshot guard. On Windows, the driver reads the position and size of the taskbar and marks it as a volatile region.

  On Windows, the driver reads no controls when the foreground window is on another monitor. On macOS and Windows, `type` fails when the element that gets keys is on another monitor, until the model clicks a window on the main display. A symbol keypress that the driver sends as text, such as Shift+8, fails in the same way. On macOS this includes Spotlight, which does not become the frontmost app. If the native helper does not compile or start, or macOS has not given the Accessibility permission, the driver logs one warning with the reason. While a session reads no controls, the realtime checks slow down from every 300 ms to every 5 seconds. The helper folder in the temp directory is removed when Node exits, or on the next start.

  On Windows, a screenshot shows the whole main display when its scale is over 100%. Before, it showed only the top-left part, so a click from the screenshot missed its target. A single symbol key, such as `*`, is sent as text, so the keyboard layout cannot change it into another character.

  On macOS and Windows, Shift and a US number-row or symbol key, such as Shift+8, is sent as its US symbol (`*`). Models press these chords for symbols, and on another keyboard layout the same keys type a different character.

  On macOS, a fill with a line break in a Chrome rich text editor, such as the Linear issue description, now passes its check. Chrome reads each line break back with a zero-width space after it, so the check failed and a predictive plan stopped after that field.

- [#2540](https://github.com/TanStack/ai/pull/2540) [`f0f28cf`](https://github.com/TanStack/ai/commit/f0f28cf2df5e4f2c8805e8122d8ddfc40507fa0d) - `localComputer()` lets a model inspect and operate the foreground window on macOS and Windows. Field values stay out of the tool result. By default, `computer.run()` reads available native controls before the first model call. Pass `initialObservation: false` to skip this read or `'screenshot'` for an image. With `readText`, the model can see static text and fill up to eight empty fields in one call. Each edit gets a local check. Desktop screenshots and input remain available.

  Call `computer.run({ adapter, task, fallbackAdapter })` for one chat task. The optional fallback runs only on failure before the first tool call. Set `reasoning` and `fallbackReasoning` to tune the two models separately. Add `browser: playwrightAdapter()` to the local driver and pass `target: 'browser'` to `run` or `runPlan` for a separate browser context.

  With `browser: playwrightAdapter()` on a local driver, the model can switch between the desktop and a separate browser in one chat. Register `computer.tools`, `computer.middleware` and `computer.interrupt` as usual. A task with an explicit target stays on that target.

  Pass `controls: { mac, windows }` to `localComputer`. Each entry accepts native options, a window selector or a session. Only the current platform's selector runs. You can still pass a single session.

  Use `runPlan({ steps })` for an approved sequence. The runner checks names, order, arguments and visible field values. Provide a `verify` function for button presses, insertions and submissions. Add a `planner` with a streaming text adapter and an optional fallback to request actions from a model.

  On Windows, choose a window with `listWindowsApplications()`. Pass its `pid` and `hwnd` to `windowsControls`. For a web page, you can require an exact URL. A mixed checkbox reports `selected: null` and offers no actions.

  For custom policies, check each action with `allow` and its effect with `verifyStep`. On macOS, button lookups and presses accept a hit on the button’s own passive label. The Mac driver batches accessibility reads and supports `confirm` on focused fields.

  In Chromium on a Mac, `insert` writes directly to an empty or fully selected plain text area. It sends no keystrokes and leaves the clipboard alone.

  `streamControlPlan` accepts groups of up to eight predicted actions. The runner checks each action against live controls and the shared action limit.

  Call `listMacApplications()` to find the foreground app. Choose which controls to expose with `modelControlPlan`. Pass `planner` and `permissions` to `createComputerUse` or the harness plugin to give a chat model only the `computer_plan` tool.

  Send Mac keyboard shortcuts with their modifier flags. With accessibility enabled on macOS 14 or later, the local driver uses ScreenCaptureKit for screenshots and zoom.

  With adaptive screenshot timing, a screenshot-only request returns after the quiet period even when the screen has not changed.

  Streamed control plans read one action ahead while the current action runs. With `realtime` on, `localComputer()` monitors native controls and streams Mac screen frames on macOS 14 or later. Use `allowMenu` to approve native menu paths. Call `driver.close()` after each task.

  Use `execution: { strategy: 'predictive', planner, fallback }` to plan from native controls or named browser fields. When no controls are available, the chat adapter gets a screenshot. Screen actions check the latest frame by default. Set `strategy: 'standard'` on `run` to skip prediction for one task. A custom `execution.allow` policy keeps the task limited to control actions. The driver verifies blank field edits locally. On macOS it can also switch tabs and running apps and select Chromium list options. Use `driver.warmup?.()` to start foreground control checks before the first command and `driver.stopCapture?.()` to stop screen capture between commands.

### Patch Changes

- Updated dependencies [[`181bbd8`](https://github.com/TanStack/ai/commit/181bbd8e7e65318eb404b154ea671b4fb4fa7960), [`181bbd8`](https://github.com/TanStack/ai/commit/181bbd8e7e65318eb404b154ea671b4fb4fa7960), [`181bbd8`](https://github.com/TanStack/ai/commit/181bbd8e7e65318eb404b154ea671b4fb4fa7960), [`e4085ab`](https://github.com/TanStack/ai/commit/e4085ab5db85e55ba8397d9000ef2cc480e07e23), [`f0f28cf`](https://github.com/TanStack/ai/commit/f0f28cf2df5e4f2c8805e8122d8ddfc40507fa0d)]:
  - @tanstack/ai-computer-use@1.4.0

## 1.0.0

### Major Changes

- [#1840](https://github.com/TanStack/ai/pull/1840) [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e) - TanStack AI 1.0.0. This release removes every API that was deprecated in 0.x. Read the upgrade guide before you upgrade: https://tanstack.com/ai/latest/docs/migration/v1
  - Removed all `@deprecated` exports, options, fields, and type aliases. Each one has a replacement that already shipped in 0.x.
  - Removed `addToolApprovalResponse()` from `ChatClient` and every chat hook. Resolve the bound `tool-approval` interrupt with `resolveInterrupt` instead. The devtools event `tools:approval:responded` is also removed.
  - Removed the old wire formats: the CUSTOM `approval-requested` and `tool-input-available` events, the `[DONE]` SSE line, the `data` copy of `forwardedProps`, pre-binding interrupt descriptors and their `approval_required` and `client_tool_input` reasons, and the STEP events that adapters sent next to `REASONING_*` events. Use a 1.0 client with a 1.0 server.
  - Removed the `toolName` alias from `TOOL_CALL_START` chunks. Read `toolCallName` instead.
  - `threadId` is now required on `useChat` and every other chat hook, `ChatClient`, the generation hooks and clients, `chat()`, `summarize()`, the generation functions, `codeModeWithSnippets()`, `selectRelevantSnippets()`, `CompactionContext`, and `SummarizeInput`. TanStack AI no longer makes a thread id for you. Pass a stable id for each conversation. `createChatHook` factory options no longer take `threadId`: pass it on each hook call. Octane generation hooks take `threadId` instead of `id`. `@tanstack/ai-sandbox` removes `resolveDurableThreadId` and `DurableThreadIdRequiredError`.
  - The published `@tanstack/ai-octane/ui` types are now strict. `UI.Messages`, `UI.Message`, `UI.Part`, and `UI.Interrupts` type their render children. `ToolProps` types `part.input` and `part.output` for the named tool. `toolsComponents` and `interruptsComponents` are required when the chat options declare tools or named interrupts. Code that relied on the old loose types can fail to compile.
  - A connection adapter's `connect()` and `send()` need the run context (with `threadId`) as their fourth argument. `ChatClient` and the generation clients pass it.
  - `@tanstack/ai-sandbox`: `createToolBridgeCore()`, `startHostToolBridge()`, a `ToolBridgeProvisioner`, and `executeHostTool()` take a required `threadId`. Bridged tools get it in their context.
  - `@tanstack/ai-sandbox`: the harness tool bridge and `executeHostTool()` refuse a tool with `needsApproval`. Before, the tool ran with no approval. Remove `needsApproval`, or run the tool with an HTTP adapter.
  - `stream()` and `rpcStream()` pass the AG-UI `RunAgentInput` for the run as the fourth factory argument, the same body the HTTP adapters send. Read it on the server with `chatParamsFromRequestBody()` or `generationParamsFromBody()`, so `threadId`, `runId`, and interrupt `resume` reach a server function. `RunAgentInput` is exported from `@tanstack/ai/client`.
  - A generation `fetcher` gets `threadId` and `runId` in its second argument, next to `signal` and `headers`. Pass them to the server generation call.
  - `generationParamsFromBody()` and `generationParamsFromRequest()` read the generation input from `forwardedProps`. A server that reads `body.data` gets `undefined`. Read `body.forwardedProps` instead. They also require `threadId` and `runId` and return them as strings, the same as `chatParamsFromRequestBody()` and the AG-UI `RunAgentInput`. A body that holds only the input is rejected.
  - Removed the readers for data saved in old 0.x formats (old Cloudflare run-log records, a bare `UIMessage[]` from client persistence, artifact records without `blobKey`).
  - Removed provider models that are shut down.
  - `@tanstack/ai-react-ui`, `@tanstack/ai-solid-ui`, and `@tanstack/ai-vue-ui` get no 1.0 release. Import from `@tanstack/ai-react/ui`, `@tanstack/ai-solid/ui`, or `@tanstack/ai-vue/ui`.

### Patch Changes

- Updated dependencies [[`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e)]:
  - @tanstack/ai-computer-use@1.0.0

## 0.1.0

### Minor Changes

- [#1837](https://github.com/TanStack/ai/pull/1837) [`824ee98`](https://github.com/TanStack/ai/commit/824ee98060983dd2b5728f288cecefa6a1250325) - Add computer use that runs the same code on OpenAI and on Anthropic. A driver controls the machine. The Playwright and sandbox drivers give each thread its own machine.

  New packages:
  - `@tanstack/ai-computer-use` adds `createComputerUse()`. It returns `tools`, a middleware, a safety-check interrupt, and `close`. Each `threadId` gets its own machine, action queue, and approvals. A thread that stays idle for `idleTimeout` (10 minutes by default) closes.
  - `@tanstack/ai-computer-playwright` adds `playwrightComputer()`, which opens one browser page for each thread. `createPlaywrightComputerDriver()` controls one page that you give it. Both add a `navigate` tool that opens `http:` and `https:` URLs.
  - `@tanstack/ai-computer-sandbox` adds `sandboxComputer()`, which creates one Linux desktop sandbox for each thread from any `@tanstack/ai-sandbox` provider, like `e2bSandbox({ template: 'desktop' })`. `createSandboxComputerDriver()` controls one sandbox that you give it.
  - `@tanstack/ai-computer-local` adds `localComputer()`, which lets the model use the mouse, keyboard, and main screen of the machine that runs `chat()`. It works on Windows, macOS, and Linux with `@jitsi/robotjs`.

  Changes in existing packages:
  - `@tanstack/ai` adds `threadId` to `ToolExecutionContext`. It also adds the computer tool metadata reader in `@tanstack/ai/adapter-internals`.
  - `@tanstack/ai-anthropic` and `@tanstack/openai-base` send the generic computer tool to the model as the native computer tool of the provider.
  - `@tanstack/ai-openai` marks the models that support the `computer` tool.

  ```ts
  const computerUse = createComputerUse({
    driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
  })

  chat({
    adapter,
    messages,
    threadId,
    tools: computerUse.tools,
    middleware: [computerUse.middleware],
    interrupts: [computerUse.interrupt],
  })

  await computerUse.close(threadId) // one thread
  await computerUse.close() // every thread, and the browser
  ```

  The `ai-core` agent skill routes computer use to `@tanstack/ai-computer-use` and its three drivers.

### Patch Changes

- Updated dependencies [[`824ee98`](https://github.com/TanStack/ai/commit/824ee98060983dd2b5728f288cecefa6a1250325)]:
  - @tanstack/ai-computer-use@0.1.0
