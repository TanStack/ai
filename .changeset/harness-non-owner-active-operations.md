---
"@tanstack/ai-harness": patch
---

Include the running turn from the log in `activeOperations` when a snapshot is read on a host that does not own
the thread. Before, `activeOperations` was empty on non-owning hosts, so a view opened mid-turn started
replaying from `head` and missed chunks streamed before it joined.
