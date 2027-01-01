---
'@tanstack/ai-gemini': patch
---

Gemini realtime sessions now apply `temperature: 0` when you set it. Before, `0` was ignored and the session ran with the default of `1`. The default does not change.
