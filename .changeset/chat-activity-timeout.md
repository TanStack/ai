---
'@tanstack/ai': minor
---

Add an optional `timeout` (in milliseconds) to `chat()`, built on `createActivityAbortControls`. It composes with `abortController` so the first abort wins, races stalled provider streams and structured-output calls with iterator cleanup, clears the timer on settle, rejects with `TimeoutError`, and routes timeouts to middleware `onAbort` instead of `onError`.
