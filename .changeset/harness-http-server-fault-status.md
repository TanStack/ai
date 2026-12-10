---
'@tanstack/ai-harness': patch
---

Return HTTP `500` with a generic error body (and a generic `internal` error message on WebSocket frames) for unexpected server faults instead of `400` with internal error details, while keeping `400` for invalid client inputs and malformed JSON.
