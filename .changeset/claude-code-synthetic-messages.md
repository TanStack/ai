---
'@tanstack/ai': minor
'@tanstack/ai-claude-code': minor
'@tanstack/ai-sandbox': patch
---

Surface the messages Claude Code adds to the conversation itself, such as the body of a Skill the model loads. The adapter dropped them, so no middleware or log could see text the model read. Each now becomes a CUSTOM `claude-code.synthetic-message` event (`SYNTHETIC_MESSAGE_EVENT`) with the message's `content` as the CLI sent it, typed as `ClaudeCodeSyntheticMessageEvent` in `KnownCustomEvent`.
