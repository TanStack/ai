---
'@tanstack/ai': patch
---

`StreamProcessor` no longer appends a slice of the accumulated text segment to the message content for each `TEXT_MESSAGE_CONTENT` delta. In V8 such a slice can keep the segment's whole backing string alive, so memory grew with the square of the message length. 3,000 deltas of 16 characters retained about 69 MiB. They now retain about 0.4 MiB. The text that streams out is unchanged.
