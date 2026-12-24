---
'@tanstack/ai-gemini': minor
'@tanstack/ai-computer-use': minor
---

Use `geminiText` with `createComputerUse` to control a browser or desktop. Register the same tools, middleware and interrupt in `chat()`. Gemini can request approval before an action and receives a screenshot after it runs.

The `actionResolver` option on `createComputerUse` now supports Gemini alongside OpenAI and Anthropic.
