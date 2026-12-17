---
'@tanstack/openai-base': patch
---

A failed computer call with no earlier screenshot now sends a blank placeholder image. Before, the Responses API refused the request because the call output had no image.

Text that a computer tool returns beside its screenshot now reaches the model in a user message after the call output.
