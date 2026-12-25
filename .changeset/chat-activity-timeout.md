---
'@tanstack/ai': minor
'@tanstack/ai-persistence': patch
'@tanstack/ai-sandbox': patch
---

Add an optional `timeout` (in milliseconds) to `chat()`, built on `createActivityAbortControls`. It composes with `abortController` so the first abort wins, races stalled provider streams and structured-output calls with iterator cleanup, propagates parent deadlines into subagent `ctx.chat()` calls without starting a new timer, clears the timer on settle, rejects with `TimeoutError`, and routes timeouts to middleware `onAbort` with `timedOut: true` (keeping `cancelRequested: false`) so durable sandbox and persistence middleware terminalize the run instead of detaching.
