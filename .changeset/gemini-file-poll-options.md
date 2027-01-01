---
'@tanstack/ai-gemini': patch
---

`uploadGeminiFile` now rejects an invalid `pollIntervalMs` (NaN, zero, negative, infinite, or above the `setTimeout` limit) and a NaN or negative `timeoutMs` before uploading, instead of busy-polling the Files API or waiting forever for a file stuck in `PROCESSING`.
