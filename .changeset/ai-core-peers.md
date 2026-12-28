---
'@tanstack/ai-client': patch
---

Declare `@tanstack/ai` as a peer dependency of `@tanstack/ai-client`. An app that pins an older `@tanstack/ai` now gets a peer dependency warning or error at install time instead of a second copy.
