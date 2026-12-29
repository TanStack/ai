---
'@tanstack/ai-gemini': patch
---

Fix Gemini `generateContent` usage so `promptTokens` includes `toolUsePromptTokenCount`. With built-in tools such as URL context or Google Search, the tool results are billed as input and counted in `totalTokenCount`, but `promptTokens` left them out, so it no longer added up with `completionTokens` to `totalTokens`. The same applies to the Gemini Live (realtime) usage. Usage from the Interactions API is not changed.
