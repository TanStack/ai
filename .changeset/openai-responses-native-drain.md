---
'@tanstack/openai-base': patch
---

Let the built-in OpenAI Responses client finish reading the response body after
a final event. Cancel the read after a short timeout if the body stays open.
