---
'@tanstack/ai-skills': patch
---

`skillsCatalogPlugin` now serves `virtual:tanstack-skills` as plain JavaScript. The module ended with `as const`, which is TypeScript syntax, so `vite build` and the Vite dev server failed with a parse error for every app that imported the catalog.
