---
'@tanstack/ai-computer-use': patch
---

A batched Anthropic computer call no longer promises a screenshot that may not come. Its text now says a later action returns the screenshot, and tells the model to take one if that action fails. A later computer call with no `action` no longer makes an earlier call skip its screenshot.
