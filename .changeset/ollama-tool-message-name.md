---
'@tanstack/ai-ollama': patch
---

Name tool messages after the call that issued them. The adapter now sends `tool_name` on each Ollama tool message, recovered from the matching assistant tool call (a message's own `name` still wins). Strict chat templates such as muse-glimmer's reject a tool message with no name or call ID, which previously ended every multi-step tool flow with those models after the first tool result.
