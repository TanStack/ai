---
'@tanstack/ai-computer-use': minor
'@tanstack/ai-computer-local': minor
---

Use `localComputer({ accessibility: true })` to let a model inspect and operate the foreground window on macOS and Windows. Field values stay out of the tool result. By default, `computer.run()` reads available native controls before the first model call. Pass `initialObservation: false` to skip this read or `'screenshot'` for an image. With `readText`, the model can see static text and fill up to eight empty fields in one call. Each edit gets a local check. Desktop screenshots and input remain available.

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

Streamed control plans read one action ahead while the current action runs. With `localComputer({ realtime: true, accessibility: true })`, the driver monitors native controls and streams Mac screen frames on macOS 14 or later. Use `allowMenu` to approve native menu paths. Call `driver.close()` after each task.

Use `execution: { strategy: 'predictive', planner, fallback }` to plan from native controls or named browser fields. When no controls are available, the chat adapter gets a screenshot. Screen actions check the latest frame by default. Set `strategy: 'standard'` on `run` to skip prediction for one task. A custom `execution.allow` policy keeps the task limited to control actions. The driver verifies blank field edits locally. On macOS it can also switch tabs and running apps and select Chromium list options. Use `driver.warmup?.()` to start foreground control checks before the first command and `driver.stopCapture?.()` to stop screen capture between commands.
