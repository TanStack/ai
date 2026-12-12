---
'@tanstack/ai-anthropic': patch
---

`reasoning: 'off'` on `claude-sonnet-5-5` sends `thinking: { type: 'between_tools' }`. The request has no `display`, `budget_tokens`, or `block_binding`, and it does not send the `thinking-binding-controls-2026-08-01` header. Notes between tool calls still arrive as `thinking` blocks.
