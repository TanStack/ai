---
'@tanstack/ai-openrouter': patch
'@tanstack/ai': patch
---

Reset OpenRouter Chat Completions reasoning lifecycle state after closing a reasoning block so interleaved reasoning deltas open a fresh balanced `REASONING_START`/`REASONING_END` pair, and flush/reset `StreamProcessor` text segment state when a new thinking part is appended after text so visible text is not duplicated.
