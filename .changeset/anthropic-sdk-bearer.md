---
'@tanstack/ai-anthropic': major
---

The Anthropic adapter now sends API keys as `Authorization: Bearer <key>` to match Anthropic SDK 1.20.0. Update proxies and request mocks that expect `x-api-key` to read `Authorization` instead.
