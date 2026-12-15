---
'@tanstack/ai-vercel-gateway': patch
---

Stop classifying explicit non-chat Vercel AI Gateway catalog types (`speech`, `transcription`, `realtime`, `evaluation`, `extraction`, and other unrecognized non-empty `type` values) as chat models, and regenerate `model-meta.ts` from the pinned catalog.
