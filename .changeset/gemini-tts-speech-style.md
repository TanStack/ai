---
'@tanstack/ai-gemini': minor
---

`geminiSpeech` accepts `gemini-3.8-flash-tts` and `gemini-3.8-flash-lite-tts`, and a new `modelOptions.speechMetadata.style` option. The adapter sends a non-empty `style` as `speechMetadata` on the text part of the request, for example `"whispered, nervous"`. For the Gemini 3.8 TTS models, the adapter rejects `turns` and `multiSpeakerVoiceConfig` before the request.
