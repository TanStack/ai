---
'@tanstack/ai-perplexity': patch
---

Validate `max_tokens_per_page` as a positive integer and reject empty `search_domain_filter` entries in the Perplexity search client instead of forwarding them to the API.
