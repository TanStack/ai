---
'@tanstack/ai': patch
'@tanstack/ai-gemini': patch
'@tanstack/ai-openai': patch
---

Fix `extendAdapter` dropping the reasoning levels you declare with `createModel`. Gemini and OpenAI now send the mapped level for `chat({ reasoning })`. TypeScript checks the levels and token budget for each custom model.
