---
'@tanstack/ai-fal': patch
---

`falSpeech` now downloads the generated audio through the `fetch` passed in the adapter config. Before, that download always used the global `fetch`, so a configured proxy, instrumentation, or test fetch was bypassed for the audio request.
