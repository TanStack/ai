---
'@tanstack/ai-gemini': minor
---

`geminiSpeech` accepts `gemini-3.8-flash-tts` and `gemini-3.8-flash-lite-tts`, and a new `modelOptions.speechMetadata.style` option. The adapter sends a non-empty `style` as `speechMetadata` on the text part of the request, for example `"whispered, nervous"`. On Vertex AI and Gemini Enterprise, the adapter rejects `style` before the request. The Gemini 3.8 TTS models take one voice: their capabilities have no `maxSpeakers`, and the adapter rejects `multiSpeakerVoiceConfig` and `systemInstruction` for them before the request. Their `modelOptions` type has neither option.
