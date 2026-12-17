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
- A request that sends the thread a server stored, with the answers in `resume`, now resumes as a request with the client's chat does: an approved client tool that waits on the client keeps its approval reply in the stored thread, and the answers the client sent come before the results the run makes. A tool result that the chat already shows fires no `onMessagesChange`.
- Durable takeovers: a stored `RUN_STARTED` counts as the start of the run, so the second host sends no second `RUN_STARTED`, and the run's own `RUN_FINISHED` (for example an interrupt) is not marked as stored.
- Subagents: when a routed child fails the run, the cards stay on `assistant:<runId>`. After an interrupt snapshot, the card of an agent tool call stays before the tool results. A child that a later model call starts gets `parentRunId`.
- Subagents: when main waits for an approval after a handoff, the interrupt snapshot no longer shows the host row's text as a second message, and the cards stay before main's tool call.
- Subagents: when a routed child fails the run, `chat()` stops each sibling that waits for an approval (`SUBAGENT_ERROR` with the message `Stopped`), because nobody can answer its interrupt after the failure. A card that ends with an error loses its `interruptIds`.
- `@tanstack/ai-persistence`: `reconstructChat` puts subagent cards where the live chat shows them, keeps `description` and `parentSubagentRunId`, detects approval replies by their mark, shows a tool call that waits for an approval as `approval-requested`, with its approval, in the chat and in a child's card, and stores `stopReason: 'error'` on the host row of a routed run that a child fails.
