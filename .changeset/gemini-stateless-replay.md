---
'@tanstack/ai-gemini': patch
---

Fix `geminiTextInteractions` so it replays conversation history without a previous interaction id. With `store: false`, tool calls now keep their thought signatures and send the full history with each result.
