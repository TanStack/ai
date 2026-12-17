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
- Tool approvals survive a reload: `chat()` stores the user's answer as `metadata.tanstack.approval` (`{ id, approved? }`) on the tool row and on `TOOL_CALL_RESULT`, and the reload rebuilds `part.approval`. A denial that a client sends only in the chat now writes a denied tool result.
- `StreamProcessor.addUserMessage` takes an optional sender `name` as its 4th argument.
- Stored tool rows follow the order the results came in, and an approval reply gives way to its real result. An approved client tool that waits on the client shows as `approval-responded` and keeps its approval after it runs. A snapshot that changes nothing fires no `onMessagesChange`.
- A stored assistant row's `createdAt` is the time its model call started. A reload gives repeated stored message ids a suffix (`-2`, `-3`). `StreamProcessor` ignores `metadata.tanstack.createdAt` on stream events.
- `@tanstack/ai-persistence`: `reconstructChat` puts subagent cards where the live chat shows them, keeps `description` and `parentSubagentRunId`, detects approval replies by their mark, and shows a child's tool call that waits for an approval as `approval-requested`.
