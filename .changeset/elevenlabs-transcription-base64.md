---
'@tanstack/ai-elevenlabs': patch
---

`elevenlabsTranscription` now uploads a plain base64 string as an audio file. The adapter sent it to ElevenLabs as a URL, so the transcription failed.
