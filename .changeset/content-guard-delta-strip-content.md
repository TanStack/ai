---
'@tanstack/ai': patch
---

Strip the adapter-era cumulative `content` field from unchanged `TEXT_MESSAGE_CONTENT` chunks in `contentGuardMiddleware` (`strategy: 'delta'`), preventing text redacted or dropped via `blockOnMatch` on earlier chunks from leaking to downstream `onChunk` middleware.
