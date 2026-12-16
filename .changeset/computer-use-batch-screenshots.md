---
'@tanstack/ai-computer-use': minor
---

When one model turn has several Anthropic computer calls, only the last call that takes a screenshot waits `screenshotDelay` and returns a screenshot. Each earlier call runs with no wait and returns a short text. Set `batchScreenshots: false` on `createComputerUse` to give each call its own wait and screenshot.
