---
'@tanstack/ai-harness': patch
---

An input id now runs once when two hosts share a log and one of them has not read the records of the other yet. Before, that host stored a second `harness.input` with an id that the log already had, and ran the turn again. The write now checks the id again after it takes the log and reads those records. The send answers as a duplicate, or as a `conflict` for another payload.
