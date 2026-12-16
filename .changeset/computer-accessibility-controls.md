---
'@tanstack/ai-computer-local': minor
'@tanstack/ai-computer-playwright': minor
---

Use `findWindowsControl`, `findMacControl` or `findBrowserControl` to find one enabled control by role and accessible name. The helpers check the click point and return driver coordinates. If they cannot identify the target, they return `undefined`.

Use `watchBrowserFrames` to receive PNG frames from a Chromium page. Abort the stream to release its session.
