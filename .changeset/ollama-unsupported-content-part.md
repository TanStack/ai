---
'@tanstack/ai-ollama': patch
---

`ollamaText` now throws an error when a user message has a document, audio, or video part with a `data` or `url` source. Before, it removed the part and sent the rest, so the model answered without the attachment.
