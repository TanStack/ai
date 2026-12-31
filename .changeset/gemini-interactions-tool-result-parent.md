---
'@tanstack/ai-gemini': patch
---

If `chat()` starts from `modelOptions.previous_interaction_id`, `geminiTextInteractions` now sends a tool result to the interaction that made the call. Before, it sent the result to the interaction that you passed in.
