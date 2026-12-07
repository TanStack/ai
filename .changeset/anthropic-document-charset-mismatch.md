---
'@tanstack/ai-anthropic': patch
---

Fail before the request when the bytes of a text document do not match its charset. Before, the adapter replaced each bad byte with a U+FFFD character and sent the damaged text to Anthropic.
