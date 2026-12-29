---
'@tanstack/ai': minor
---

Add `smoothStream(stream, { chunking, delayMs })`. It sends the text of a `chat()` stream word by word, line by line, or in the segments of an `Intl.Segmenter`, with a short pause after each piece. All other events keep their place.
