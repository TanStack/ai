---
'@tanstack/ai-gemini': patch
---

`geminiText` now ends a text message that is followed by a tool call. Before, `TEXT_MESSAGE_END` was missing, so strict AG-UI clients rejected the run and AI SDK clients kept the text part in the `streaming` state.
