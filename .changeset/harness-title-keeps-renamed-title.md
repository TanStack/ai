---
'@tanstack/ai-harness': patch
---

`title()` no longer replaces a title that the session got while the title call ran, such as a rename by the user. It writes its title only when the session index entry still has none.
