---
'@tanstack/ai-ollama': patch
---

Forward the top-level `dimensions` option in `OllamaEmbeddingAdapter.createEmbeddings()` to Ollama's `/api/embed` request when supplied, and omit it when absent so Ollama handles model-specific dimension constraints.
