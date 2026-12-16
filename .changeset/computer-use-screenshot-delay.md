---
'@tanstack/ai-computer-use': patch
---

A normal computer action now returns its screenshot 250 ms after the action. The default was 500 ms. If a page updates slowly or animates for a long time, set `screenshotDelay` in `createComputerUse`.
