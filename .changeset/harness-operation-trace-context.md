---
'@tanstack/ai-harness': patch
---

Run model turns, agent runs, and command handlers in the active OpenTelemetry context of their `harness.operation` span when `observability.tracer` is configured. Requires an async OpenTelemetry context manager (such as `AsyncLocalStorageContextManager`) registered in the runtime so nested spans across `await` boundaries (such as `otelMiddleware` chat spans) become child spans of `harness.operation`.
