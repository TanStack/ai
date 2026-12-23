---
'@tanstack/ai': patch
'@tanstack/ai-openai': patch
---

Remove the OpenAI model ids that OpenAI shut down on 2026-10-23 and 2026-12-01: `gpt-4`, `gpt-4-turbo`, `gpt-4.1-nano`, `o1`, `o1-pro`, `o3-mini`, `o4-mini`, `gpt-image-1`, and `gpt-image-1-mini`. The types and exported model lists no longer accept them. Use OpenAI's replacements, which the package already exports: `gpt-5.6-sol`, `gpt-5.6-luna`, `gpt-5.6-terra`, `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`, `gpt-image-2.6-flare`, and `gpt-image-2.6-sunburst`. `@tanstack/ai` updates its `generateImage` and middleware examples.
