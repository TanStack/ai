---
'@tanstack/ai-durable-stream': patch
---

Stop retrying `read('now')` after a response-body read failure when no `control` event has established a backend offset yet, even if a `data` frame was yielded before the drop.
