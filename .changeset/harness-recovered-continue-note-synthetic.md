---
'@tanstack/ai-harness': patch
---

The note that `durability.continueCutOff` adds when a turn runs again after a crash or a recoverable close now has `metadata: { tanstack: { synthetic: true } }`, like the note of a live `'continue'` retry. Views no longer show it as a message the user sent.
