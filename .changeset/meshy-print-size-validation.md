---
'@tanstack/ai-meshy': patch
---

Reject `intendedPrintHeightMm` / `intendedPrintLongestSideMm` values outside the documented 1 to 1000 mm range in `analyzeMeshyPrintability` before any request, instead of sending NaN/Infinity as `null` or failing with an opaque Meshy HTTP error.
