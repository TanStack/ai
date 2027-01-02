---
'@tanstack/ai-harness': patch
---

Keep the original user's credentials when `runTool()` resumes after approval or sign-in. Calls that start without a user stay anonymous. Recovery after a host restart no longer calls the model for an approved tool.
