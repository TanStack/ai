---
'@tanstack/ai-grok': patch
---

Honor the configured `fetch` and `defaultHeaders` on Grok's direct-JSON requests: image edits (`/images/edits`) previously always used the global `fetch` and dropped `defaultHeaders`, and video requests dropped `defaultHeaders`. A trailing slash on `baseURL` no longer produces a double slash in those request URLs.
