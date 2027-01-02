---
'@tanstack/ai-acp': patch
'@tanstack/ai-claude-code': patch
'@tanstack/ai-codex': patch
'@tanstack/ai-grok-build': patch
'@tanstack/ai-opencode': patch
---

A chat with a coding agent no longer fails on the second message with `Cannot read properties of undefined (reading 'map')`. `useChat` sends an assistant turn that has only tool calls without a `content` field, and the adapters could not put such a turn into the prompt. This happened without `modelOptions.sessionId`. With OpenCode, ACP agents and Grok Build over ACP, it also happened when the agent could not resume the session.
