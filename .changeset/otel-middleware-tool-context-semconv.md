---
'@tanstack/ai': patch
---

Activate the OpenTelemetry span context during server tool execution (`wrapToolCall`) and outbound model `fetch` calls (`wrapFetch`), and align `otelMiddleware` with GenAI semantic conventions (`gen_ai.provider.name`, `gen_ai.conversation.id`, `gen_ai.operation.name: 'execute_tool'`, `gen_ai.tool.call.arguments` / `gen_ai.tool.call.result`, and `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT`).
