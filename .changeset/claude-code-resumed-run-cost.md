---
'@tanstack/ai-claude-code': patch
---

Fix `usage.cost` on a run that resumes a Claude Code session (`modelOptions.sessionId`). The Claude Code CLI reports the total for the whole session in `total_cost_usd` on a resumed run, and the adapter passed that total through, so the sum of `usage.cost` over the runs counted the earlier spend again. `usage.cost` is now the cost of the run only. If the CLI does not report the cost of a resumed run, `usage.cost` is not set. `providerUsageDetails.totalCostUsd` and `providerUsageDetails.modelUsage` still hold what the CLI reports, which is the session total on a resumed run.
