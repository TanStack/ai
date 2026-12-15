---
'@tanstack/ai-claude-code': patch
---

Fix `usage.cost` on a run that resumes a Claude Code session (`modelOptions.sessionId`). On a resumed run, the Claude Code CLI reports the session total in `total_cost_usd`. The adapter passed that total through, so the sum of `usage.cost` over the runs counted the earlier spend again. `usage.cost` is now the cost of the run only. If the CLI does not report the cost of a resumed run, `usage.cost` is not set. `providerUsageDetails.totalCostUsd` and `providerUsageDetails.modelUsage` still hold the CLI values, which are session totals on a resumed run.
