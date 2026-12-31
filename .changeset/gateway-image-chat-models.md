---
'@tanstack/ai-llmgateway': patch
'@tanstack/ai-neon': patch
---

Exclude models that generate images directly from the LLM Gateway and Neon chat model lists and types. For Neon image models, use `neonImage` with an ID from `NEON_IMAGE_MODELS`. Chat models that accept image input or call an image tool remain available.
