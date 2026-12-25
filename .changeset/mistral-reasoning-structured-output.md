---
'@tanstack/ai-mistral': patch
---

Fix structured output when a Mistral model reasons. Mistral then sends the answer as a list of thinking and text chunks. The adapter read that list as an empty answer and failed with `Failed to parse structured output as JSON`. It now parses the text chunks.
