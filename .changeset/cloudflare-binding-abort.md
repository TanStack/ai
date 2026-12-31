---
'@tanstack/ai-cloudflare': patch
---

Pass the abort signal to `env.AI.run`. Before, in binding mode, a stopped `chat()` waited until Workers AI answered, and the model request ran to the end. Images, speech, transcription, embeddings, and `decide()` also stop now.
