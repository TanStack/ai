---
'@tanstack/ai-openrouter': patch
---

A Responses stream that ends with `response.incomplete` because of `max_output_tokens` or `content_filter` now finishes with `RUN_FINISHED` carrying the response's usage and `finishReason` `'length'` or `'content_filter'`, and includes text that arrived only on that event. `response.failed`, an incomplete response with another or no reason, and a structured output that cannot be parsed still end in `RUN_ERROR`.
