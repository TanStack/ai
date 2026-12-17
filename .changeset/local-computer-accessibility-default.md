---
'@tanstack/ai-computer-local': minor
---

`localComputer()` now reads the controls and text of the foreground window on macOS and Windows by default. A planner can act without a screenshot. Set `accessibility: { readText: false }` to skip static text and field values, or `accessibility: false` to use only screenshots. If the native helper cannot start, the driver uses robotjs screenshots and no controls.

`realtime` is now on by default. Control checks and the macOS screen stream start on the first screenshot or control read, and stop after 10 seconds without one. A stream screenshot waits until two frames match. Set `realtime: false` to capture each screenshot on demand.
