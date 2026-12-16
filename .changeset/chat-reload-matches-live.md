---
'@tanstack/ai': minor
'@tanstack/ai-persistence': patch
---

A reloaded chat now shows the same messages as the live chat.

- `chat()` wraps each model call in `STEP_STARTED` / `STEP_FINISHED`. `STEP_FINISHED` carries the call's `finishReason`, `model` and `responseId`. `StreamProcessor` starts a new message after `STEP_FINISHED`, so a later call's text or thinking no longer joins the earlier message. `chat()` drops STEP events that an adapter sends.
- `RUN_STARTED` comes first in `outputSchema` runs, and the live chat gets each call's `finishReason`.
- A tool output that contains `pendingExecution` keeps its value after a reload. An approval reply is marked with `metadata.tanstack.toolResultKind: 'approval'`. A stored reply with no mark still counts when it is exactly the reply the approval flow writes.
- Message parts are the only copy: the reload drops `metadata.tanstack.uiResources` and `metadata.tanstack.structuredOutput` from messages.
- The live chat shows one ui-resource part per tool call, tool name and uri, and never shows a malformed one.
- A user message with several text parts stays parts when it goes to the model.
- Thinking before a structured output stays one message, and a native structured call's reasoning is stored.
- A message that no event names gets the same id live and stored: the id of its first reasoning message or tool call.
- `onMessagesChange` fires only when the messages change. `onStreamEnd` fires once per run with the last shown assistant message, also after an interrupt snapshot.
- Subagents: a handoff to main is one run, and its cards stay on main's answer (or on `assistant:<runId>` when that answer is blank). The parent's middleware runs on exclusive turns. A harness child's chunks never enter the parent's message, and its card is marked with `metadata.tanstack.adapterChild`. Live cards carry `parentRunId`.
- `@tanstack/ai-persistence`: `reconstructChat` puts subagent cards where the live chat shows them, keeps `description` and `parentSubagentRunId`, and detects approval replies by their mark.
