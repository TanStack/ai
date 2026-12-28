---
'@tanstack/ai-utils': patch
---

Stop `parseSSE` from flushing partial buffered events when aborted during a pending `reader.read()`, and clear the split-CRLF lookahead flag after consuming a standalone `\n` chunk.
