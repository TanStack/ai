---
'@tanstack/ai': minor
---

Add `transcriptionSession()`, a live speech-to-text session for the server. Send audio chunks as they arrive (for example from a Twilio call) and handle `interim`, `final`, `turn-end`, `error`, and `end` events with `session.on(type, handler)`. G.711 μ-law and A-law audio is converted to PCM when a provider does not take it, and `createAudioConverter()` is exported for manual conversion. Adapter authors get `openLiveSocket()` from `@tanstack/ai/adapter-internals` and `fakeWebSocket()` plus `recordEvents()` from `@tanstack/ai/testing`.
