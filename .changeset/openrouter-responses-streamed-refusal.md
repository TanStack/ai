---
'@tanstack/ai-openrouter': patch
---

`openRouterResponsesText` now reports the words of a streamed refusal. Before, a refused streaming `chat()` run ended with the error "Refused without explanation", because the refusal part opens empty and its words arrive in later events. The final text in `response.refusal.done` is used when it arrives, also for streamed structured output. If the stream stops early, the error keeps the words that arrived.
