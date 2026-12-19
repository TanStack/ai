---
'@tanstack/ai-anthropic': patch
---

Send no text block for an empty or whitespace-only text part. A captionless image sent as an empty text part plus an image, and an assistant message of empty text parts, no longer fail every later request with a 400.
