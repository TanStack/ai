---
'@tanstack/ai-bedrock': patch
---

Support self-contained Node and Bun server bundles for `@tanstack/ai-bedrock` via the opt-in `tanstack-bedrock-bundle-sdk` package condition (nested under `node`), while preserving browser-safe default imports and optional AWS SDK peer dependencies.
