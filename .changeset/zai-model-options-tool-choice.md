---
'@tanstack/ai-zai': patch
---

Stop a `tool_choice` set in `modelOptions` from reaching Z.AI when no tools are sent. The base adapter spreads `modelOptions` into the request, so with no tools — or with `toolChoice: 'none'` dropping them — a non-`auto` `tool_choice` still went on the wire and Z.AI rejected the request. The adapter now strips it and re-adds `tool_choice: 'auto'` only alongside the tools it sends.
