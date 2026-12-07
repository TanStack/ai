---
'@tanstack/ai-mistral': patch
'@tanstack/ai-gemini': patch
---

Send the text of object-form `systemPrompts` entries (`{ content }`) to Mistral and to the experimental Gemini Interactions adapter. Both adapters joined the raw entries, so each object entry went to the model as the text `[object Object]`. String entries are unchanged.
