---
'@tanstack/ai': patch
---

`chat()` no longer ends with an approval or client-tool interrupt when the caller aborts the run during the tool phase. Tool results still go out as before.
