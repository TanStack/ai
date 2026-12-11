---
'@tanstack/ai-gemini': minor
---

`geminiSpeech` accepts `modelOptions.speechMetadata`. The adapter sends it as `speechMetadata` on the text part of the request, so `speechMetadata.style` sets the delivery style, for example `"whispered, nervous"`.
