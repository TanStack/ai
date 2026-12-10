---
'@tanstack/ai-harness': patch
---

A chat turn cancelled while a server tool runs, or before the model's first chunk, now ends its run with `RUN_FINISHED` and `outcome: { type: 'cancelled' }`, as the protocol docs describe. A turn that passes its time limit at those points ends with `RUN_ERROR` `code: 'timeout'`. Before, the run stream ended with no terminal event, so a `ChatClient` on `POST run` ended in `error`.
