---
'@tanstack/ai-anthropic': patch
---

Skip empty and whitespace-only text parts in multimodal `tool_result` content arrays, and fall back to an empty string when no non-blank parts remain. Tool results that pair an empty text part with media or contain only blank text no longer fail Anthropic's Messages API with a 400 error.
