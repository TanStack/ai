---
'@tanstack/ai-anthropic': patch
---

Skip empty and whitespace-only text parts in an assistant message, and in a user message that has other content. Skip an assistant message that has only whitespace text. A captionless image sent as an empty text part plus an image, and an assistant message with only blank text, no longer fail every later request with a 400. A user message with only blank text is still sent as it is.
