---
'@tanstack/ai-claude-code': minor
---

Surface the messages Claude Code adds to the conversation itself, such as the
body of a Skill the model loads. The CLI streams each one as a user message
with `isSynthetic: true`, right after the result of the call that caused it.
The adapter dropped them, so no middleware or log could see text the model
read. Each now becomes a CUSTOM `claude-code.synthetic-message` event
(`SYNTHETIC_MESSAGE_EVENT`) whose value is the message's `uuid` and `content`
as the CLI sent them (`ClaudeCodeSyntheticMessage`).
