---
'@tanstack/ai-computer-local': minor
'@tanstack/ai-computer-playwright': minor
---

Use `findWindowsControl`, `findMacControl` or `findBrowserControl` to find one enabled control by role and accessible name. The helpers check the click point and return driver coordinates. If they cannot identify the target, they return `undefined`.

Use `playwrightAdapter()` as the `browser` option on `localComputer` to run web tasks in a separate Playwright context.

Give `playwrightComputer` or `createPlaywrightComputerDriver` a `controls` map of accessible names to HTML roles. Use `runPlan` to fill fields, press buttons and select options. The driver checks the original elements again before it acts.

Use `watchBrowserFrames` to receive PNG frames from a Chromium page. Abort the stream to release its session.
