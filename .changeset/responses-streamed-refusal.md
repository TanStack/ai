---
'@tanstack/openai-base': patch
---

Responses adapters now report the words of a streamed refusal. Before, a refused streaming `chat()` run ended with the error "Refused without explanation", because the refusal part opens empty and its words arrive in later events.
