---
'@tanstack/ai-gemini': patch
---

Add `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-4-neon` and `gemini-3.1-pro-preview-customtools` to `geminiText`. Give `gemini-4-argon` its reasoning levels (`low`, `medium`, `high`) so `chat({ reasoning })` sends `thinkingConfig`, let it combine tools with a response schema, and update its price to $4 / $20 per million tokens.
