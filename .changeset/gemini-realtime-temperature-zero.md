---
'@tanstack/ai-gemini': patch
---

Gemini realtime sessions now use a `temperature` of `0`. Before, `0` was ignored and the session ran with the default temperature of `1`.
