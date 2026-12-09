---
'@tanstack/ai': minor
'@tanstack/ai-gemini': minor
---

`geminiImage` supports `gemini-nano-banana-3`: sizes up to `8K`, `imageConfig.background`, `imageConfig.mimeType`, `imageConfig.task` (`'upscale'` and `'svg_layering'`), mask edits with `metadata.role: 'mask'`, and video prompt parts. Every Gemini image model takes `modelOptions.googleSearch` for Google Search grounding. `{ imageSearch: true }` adds Image Search, except on `gemini-3-pro-image` and `gemini-3.1-flash-lite-image`, where it does not compile.

`ImageGenerationResult` has two new optional fields: `text` (the text the model wrote next to the images) and `grounding` (the sources and the search suggestions that Google requires you to show). `GeneratedImage` has a new optional `contentType`. `gemini-3.1-flash-image` is marked deprecated.
