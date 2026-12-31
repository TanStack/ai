---
'@tanstack/ai-typesafe': patch
---

Honor the documented `timeout` config in the TypeSafe evaluate adapter. It was accepted but never read, so a hung request ran until the caller aborted it; the request now aborts after `timeout` milliseconds (30s by default, `0` or `Infinity` disables the deadline), combined with the caller's `abortSignal`.
