---
'@tanstack/ai-vue': patch
---

Open the `useChat({ live: true })` subscription on mount instead of in `setup`, so a server render no longer starts a subscription that is never closed.
