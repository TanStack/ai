---
'@tanstack/ai-elevenlabs': patch
---

`elevenlabsTranscription` no longer adds spaces between the words of a segment in languages that do not use them, such as Japanese, Mandarin, and Thai. Segment text now uses the spacing that ElevenLabs returns, so it matches `text`.
