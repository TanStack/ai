---
'@tanstack/openai-base': patch
---

Emit at most one `REASONING_ENCRYPTED_VALUE` event per reasoning message in the Responses API adapter, and track reasoning items individually instead of via shared scalar state. When a Responses-compatible provider such as Azure OpenAI Responses / Microsoft Foundry omits `encrypted_content` on `response.output_item.done` and attaches it on `response.completed`, the adapter previously emitted an ID-only `REASONING_ENCRYPTED_VALUE` on item completion and a second event with `encrypted_content` on `response.completed` (and also emitted a redundant duplicate even when `output_item.done` already included `encrypted_content`). The adapter now defers ID-only reasoning signatures until terminal finalization, pairs completed items back to their corresponding reasoning messages without cross-item ciphertext leakage, and still flushes ID-only signatures if no `encrypted_content` arrives before stream termination.
