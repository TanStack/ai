---
'@tanstack/ai-openai': patch
---

Convert `expires_at` from Unix seconds to milliseconds in `OpenAIVideoAdapter.getVideo()` and omit `expiresAt` when OpenAI returns `expires_at: null`. Before, `getVideo()` returned 1970 dates for numeric timestamps and `1970-01-01T00:00:00.000Z` for `null`.
