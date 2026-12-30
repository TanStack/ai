---
'@tanstack/openai-base': patch
---

Chat Completions adapters now keep a model refusal when the stream fails after it. The run ends with the code `refusal` and the refusal text, as in the Responses adapters. Before, a dropped connection or a provider error event replaced the refusal. An abort that reaches the adapter as an error still ends as `aborted`.
