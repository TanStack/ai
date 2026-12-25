---
'@tanstack/ai-anthropic': patch
---

Add no tool cache marker when the deferred placeholder is the first tool in mid-conversation tool mode. The marker went on the last tool, which was a deferred tool or the placeholder itself. The unused marker is now available for system blocks.
