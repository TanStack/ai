---
'@tanstack/openai-base': patch
---

Chat Completions adapters now report a model refusal as an error with the code `refusal` and the words of the refusal, as the Responses adapters do. Before, a refused `chat()` run finished with an empty answer, and a refused structured output failed with "response contained no content".
