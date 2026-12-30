---
'@tanstack/ai-groq': patch
---

Honor `config.fetch` in `GroqTranscriptionAdapter` (including underneath per-call `wrapFetch`) and attach the numeric HTTP `status` to errors thrown on non-2xx responses.
