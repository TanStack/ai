---
'@tanstack/ai': minor
'@tanstack/ai-claude-code': minor
'@tanstack/ai-sandbox': patch
---

Surface the messages Claude Code adds to the conversation itself, such as the
body of a Skill the model loads. The CLI streams each one as a user message
with `isSynthetic: true`, right after the result of the call that caused it.
The adapter dropped them, so no middleware or log could see text the model
read. Each now becomes a CUSTOM `claude-code.synthetic-message` event
(`SYNTHETIC_MESSAGE_EVENT`) whose value is the message's `uuid` and `content`
as the CLI sent them. `@tanstack/ai` types it as
`ClaudeCodeSyntheticMessageEvent` in `KnownCustomEvent`, so a `ChatStream`
narrows it by name.

The event reaches the client with the other custom events. The adapter docs
show a middleware that records it and drops it, and the `ai-sandbox` skill
lists it.
