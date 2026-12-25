---
'@tanstack/ai-bedrock': patch
---

Skip empty text parts in Bedrock Converse messages. Before, a message such as an image with no caption sent a blank text block, which Bedrock rejects with a `ValidationException`.
