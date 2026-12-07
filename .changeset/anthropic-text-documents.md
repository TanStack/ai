---
'@tanstack/ai-anthropic': patch
---

Send text data documents (`text/*`, JSON, XML and YAML) to Anthropic as plain text sources, decoded with the charset from the MIME type. Other non-PDF data documents now fail with a clear error before the request.
