---
'@tanstack/ai-harness': minor
---

`createHarnessHandler` takes a new option, `refusedThread: 'not_found'`. With it, a user who cannot read a thread gets the same answer as for a thread that does not exist, so a user cannot learn which thread ids exist. A read of such a thread answers as a read of a missing thread, and another refused action answers `404`. A user who can read the thread still gets `403` for a refused action. The default stays `'forbidden'` (`403`).
