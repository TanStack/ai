---
'@tanstack/ai-anthropic': patch
---

Add `claude-fable-5-2` to `anthropicText`: $8 / $40 per million tokens, a 1M-token context window, 128K output tokens, adaptive thinking, and computer use through `computer_toolset` only.

`anthropicVertexText` accepts `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` and `claude-fable-5-1`. Google's Vertex catalog lists these models, so `ANTHROPIC_VERTEX_CHAT_MODELS` now includes them.
