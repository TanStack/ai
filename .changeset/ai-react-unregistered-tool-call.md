---
'@tanstack/ai-react': patch
---

Render a tool call with `partsComponents.toolCall` when `toolsComponents` has no entry for the tool. Before, the chat UI rendered nothing for these calls. `partsComponents.toolCall` also gets the tool `result`.
