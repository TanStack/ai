---
'@tanstack/ai-meshy': patch
---

`analyzeMeshyPrintability` rejects print sizes outside 1 to 1000 mm, including `NaN` and infinity, before it sends a request. Install `zod@4` as a peer dependency.
