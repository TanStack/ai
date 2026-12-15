---
'@tanstack/ai-harness': patch
---

A log load no longer copies the whole snapshot with a JSON round trip. It copies only the usage counts, the kept host records, and the `reduce` state, which the fold changes in place, and shares the rest with the object that the store returned. The store's object still never changes, so a store that caches or freezes its snapshots keeps working. A load of a large thread blocks the event loop for less time.
