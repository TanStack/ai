---
'@tanstack/ai-vue': patch
---

`useChat({ live: true })` no longer subscribes during a server render, which never closed the subscription.
