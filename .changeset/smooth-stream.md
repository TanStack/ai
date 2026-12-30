---
'@tanstack/ai': minor
'@tanstack/ai-client': minor
'@tanstack/ai-angular': minor
'@tanstack/ai-octane': minor
'@tanstack/ai-preact': minor
'@tanstack/ai-react': minor
'@tanstack/ai-remix': minor
'@tanstack/ai-solid': minor
'@tanstack/ai-svelte': minor
'@tanstack/ai-vue': minor
---

Add `SmoothStrategy`. Pass it as `streamProcessor.chunkStrategy` to show streamed text word by word, line by line, or in the segments of an `Intl.Segmenter`, at an even pace. Only the text on screen waits: tool calls, persistence, and follow-up requests use the full text at once.

A custom `ChunkStrategy` can do the same with the new optional `createScheduler`.
