---
'@tanstack/openai-base': patch
---

A failed computer call with no earlier screenshot now sends a blank placeholder image. Before, the Responses API refused the request because the call output had no image.
