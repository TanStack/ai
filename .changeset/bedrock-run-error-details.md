---
'@tanstack/ai-bedrock': patch
---

When a Bedrock Converse chat or streaming structured-output call fails with an AWS SDK service exception, the `RUN_ERROR` now carries the exception name as `errorType`, the HTTP `status` and the `requestId` from the exception's `$metadata`, like the other adapters report them from their SDK errors.
