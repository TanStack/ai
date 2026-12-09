---
'@tanstack/ai-anthropic': minor
---

`chat({ reasoning: 'off' })` on `claude-sonnet-5-5` sends `thinking: { type: 'between_tools' }`, its lowest thinking setting, with no effort and no thinking-binding beta. Claude does not think before it answers, and updates between tool calls can still come back as thinking. Before, `off` was a type error on this model and moved to `low` at run time.
