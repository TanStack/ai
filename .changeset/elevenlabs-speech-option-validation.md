---
'@tanstack/ai-elevenlabs': patch
---

Validate ElevenLabs speech options before the request: `voiceSettings.stability`, `similarityBoost`, and `style` must be finite numbers from 0 to 1, `speed` must be finite and greater than 0, `seed` an integer from 0 to 4294967295, `optimizeStreamingLatency` an integer from 0 to 4, and `previousRequestIds` / `nextRequestIds` hold at most 3 IDs each. Invalid values now throw instead of being sent (a `NaN` voice setting previously serialized to JSON `null` and silently fell back to the voice's stored default).
