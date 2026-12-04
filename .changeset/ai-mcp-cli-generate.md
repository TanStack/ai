---
'@tanstack/ai-mcp': patch
---

`tanstack-ai-mcp generate` starts again. The ESM bundle called `require("fs")` through a helper that always throws, so the CLI died before it read a config. A TypeScript `mcp.config.ts` also loads again, because jiti is installed next to the package instead of being bundled away from its own babel file.
