---
'@tanstack/ai-isolate': minor
'@tanstack/ai-isolate-cloudflare': patch
'@tanstack/ai-isolate-daytona': patch
---

Add `wrapReplayCode` to `@tanstack/ai-isolate` for drivers that replay programs. Run the tools that a Code Mode program calls inside `try/catch`, in `Promise.allSettled()`, or without `await`, and give each call its own result when several calls run at the same time. Deploy your Cloudflare Worker again to get this fix.
