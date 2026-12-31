---
'@tanstack/ai-utils': patch
---

`mergeHeaders` now deletes a header when a `null` entry follows a value for the same name (in any case) within one source, instead of keeping the earlier value.
