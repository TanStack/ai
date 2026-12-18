---
'@tanstack/ai-gemini': patch
---

Fix Vertex AI request formatting when a user message directly follows a tool result. On Vertex AI, `GeminiTextAdapter` now keeps `functionResponse` turns separate from following non-response user turns while preserving parallel `functionResponse` grouping, multimodal tool result parts, and existing Gemini Developer API merging.
