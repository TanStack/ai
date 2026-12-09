---
'@tanstack/ai-anthropic': patch
---

An assistant message with tool calls whose `content` is an array of content parts now sends each part, as an assistant message without tool calls already does. Before, it sent one empty text block, which Anthropic rejects with a 400. Empty text parts send no block.
