---
'@tanstack/ai-compaction': patch
---

`conversationSummarizer` takes a `debug` option and passes it to its summary model call, the same option as on `chat()`. Pass `debug: false` to stop the default error logging of that call, or pass a custom logger.
