---
'@tanstack/ai-sandbox': patch
---

Fix: `readJournal` with the `poll` strategy threw the provider's abort error when the signal aborted while a poll `exec` was running. The iteration now ends with no error, the same as an abort at any other point. Errors that do not come from the abort still throw.
