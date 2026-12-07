---
'@tanstack/openai-base': patch
'@tanstack/ai': patch
---

Emit at most one `REASONING_ENCRYPTED_VALUE` event per reasoning message in the Responses API adapter, track reasoning items individually instead of via shared scalar state, and route deferred `REASONING_ENCRYPTED_VALUE` events by `entityId` in `chat()`. When a Responses-compatible provider such as Azure OpenAI Responses / Microsoft Foundry omits `encrypted_content` on `response.output_item.done` and attaches it on `response.completed`, the adapter previously emitted an ID-only `REASONING_ENCRYPTED_VALUE` on item completion and a second event with `encrypted_content` on `response.completed` (and also emitted a redundant duplicate even when `output_item.done` already included `encrypted_content`). The adapter now defers ID-only reasoning signatures until terminal finalization (including terminal error paths), pairs completed items back to their corresponding reasoning messages without cross-item ciphertext leakage, and `chat()` attaches late signatures to their matching reasoning step rather than overwriting a later step.
