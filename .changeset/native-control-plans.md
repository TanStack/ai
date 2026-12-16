---
'@tanstack/ai-computer-use': minor
'@tanstack/ai-computer-local': minor
---

Use `macControls` or `windowsControls` to discover controls in one foreground window. Pass the session to `localComputer` and call `runPlan` to run a sequence or stream actions with `streamControlPlan`. Your app authorizes each step and checks the result.

On Windows, choose a window with `listWindowsApplications()`. Pass its `pid` and `hwnd` to `windowsControls`. For a web page, you can require an exact URL. A mixed checkbox reports `selected: null` and offers no actions.

Target controls by name and check each action with `verifyStep`. Use `openaiControlPlan` from `@tanstack/ai-computer-use/openai` to start with Luna and let Terra finish an unresolved task. The Mac driver batches accessibility reads and supports `confirm` on focused fields.

In Chromium on a Mac, `insert` writes directly to an empty or fully selected plain text area. It sends no keystrokes and leaves the clipboard alone.

`streamControlPlan` accepts groups of up to eight predicted actions. The runner checks each action against live controls and the shared action limit.

Call `listMacApplications()` to find the foreground app. Choose which controls to expose with `modelControlPlan`. Pass `planner` and `permissions` to `createComputerUse` or the harness plugin to give a chat model only the `computer_plan` tool.
