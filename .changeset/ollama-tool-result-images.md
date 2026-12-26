---
'@tanstack/ai-ollama': patch
---

Send the image of a tool result to Ollama once. The adapter put the image in the `images` field, and also put its base64 data in the text of the tool message. The text now has only the text parts of the result.
