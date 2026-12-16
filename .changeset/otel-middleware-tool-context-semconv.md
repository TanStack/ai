---
'@tanstack/ai': patch
---

Propagate active OpenTelemetry span context during model streaming and server tool execution (isolating background/detached subagents under `ROOT_CONTEXT`), cap captured tool payloads with `maxContentLength`, and align `otelMiddleware` with GenAI semantic conventions (`gen_ai.provider.name`, `gen_ai.conversation.id`, `gen_ai.operation.name: 'execute_tool'`, `gen_ai.tool.call.arguments` / `gen_ai.tool.call.result`).
