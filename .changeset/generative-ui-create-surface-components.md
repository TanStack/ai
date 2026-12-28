---
'@tanstack/ai-generative-ui': patch
---

Reject `createSurface` A2UI operations with malformed inline `components` so `A2uiSurfaceStore` records an `op-malformed` diagnostic instead of throwing.
