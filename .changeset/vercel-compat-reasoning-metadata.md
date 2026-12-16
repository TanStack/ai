---
'@tanstack/ai-vercel-compat': patch
---

Preserve `providerMetadata` sent on `reasoning-start` and `reasoning-delta` chunks in `fromUIMessageStream` so reasoning signatures round-trip on multi-turn replay.
