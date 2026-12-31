---
'@tanstack/ai-deepgram': patch
---

Reject out-of-range or `NaN` numeric live transcription options in the Deepgram adapter instead of sending them to Deepgram.
