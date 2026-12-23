---
'@tanstack/ai-harness': minor
---

`createHarnessHandler` takes a new option, `refusedThread: 'not_found'`. With it, a user who cannot read a thread gets the same answer as for a thread that does not exist. A read of such a thread answers as a read of a missing thread, and another refused action answers `404`. A user who can read the thread still gets `403` for a refused action. A write to a missing thread still creates it for the user, so the option hides threads from reads and refused actions, not from writes. The default stays `'forbidden'` (`403`).
