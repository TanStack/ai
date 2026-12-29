---
'@tanstack/ai-react': minor
---

Render a tool call with `partsComponents.toolCall` when `toolsComponents` has no entry for the tool. Before, the chat UI rendered nothing for these calls. `partsComponents.toolCall` also gets the tool `result`.

The `part` of `partsComponents.toolCall` now has the general tool call type, because the tool can be one that `chatOptions` does not list. A check on `part.name` no longer narrows `part.input` or `part.output`. For typed input and output, use a `toolsComponents` entry.
