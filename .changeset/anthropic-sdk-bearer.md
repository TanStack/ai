---
'@tanstack/ai-anthropic': minor
---

The Anthropic adapter now matches SDK 1.20.0. API keys go out as `Authorization: Bearer <key>`, `anthropic-version` is `2026-10-21`, and `/v1/messages` and `/v1/files` no longer add `?beta=true`. That API version returns 400 if `temperature`, `top_p`, or `top_k` is present, so the adapter omits them on every model and `modelOptions` no longer includes those fields. Update proxies and request mocks that expect `x-api-key` or `?beta=true`. The optional `@anthropic-ai/vertex-sdk` peer is now `^1.2.3`. A non-streaming `structuredOutput()` call throws when the stop reason is `schema_enforcement_failed` or `server_timeout`. A stream already reports those stops as `RUN_ERROR`.
