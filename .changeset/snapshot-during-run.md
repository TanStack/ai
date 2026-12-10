---
'@tanstack/ai': patch
---

Keep a run open when a `MESSAGES_SNAPSHOT` arrives in the middle of it. A subscribed chat client returns to ready after that run pauses, and tool-argument deltas after the snapshot still apply.
