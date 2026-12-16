---
'@tanstack/ai-harness': patch
---

Run model turns, agent runs, and command handlers in the active OpenTelemetry context of their `harness.operation` span when `observability.tracer` is configured, so nested spans such as `otelMiddleware` chat spans become its children when a context manager is registered.
