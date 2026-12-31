---
'@tanstack/ai-harness': patch
---

A prompt queued behind a turn that stops for an approval is no longer dropped. It used to start as soon as the turn stopped, fail with "Thread has pending interrupts" and never reach the transcript. While the thread waits for interrupts, only the turn that answers them starts now; queued prompts stay queued, in order, and run after the answer.
