---
'@tanstack/ai-utils': minor
'@tanstack/ai-openai': patch
'@tanstack/ai-groq': patch
'@tanstack/ai-lovable': patch
---

The OpenAI, Groq, and Lovable transcription adapters now name an audio `Blob` or data URL after its media type, such as `audio.webm` for `audio/webm;codecs=opus` or `audio.m4a` for `audio/x-m4a`. Before, a Blob was always sent as `audio.mp3`, and a data URL took the raw subtype. A type with no known extension keeps the old name. `@tanstack/ai-utils` exports the `audioExtension` helper they share.
