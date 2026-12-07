---
'@tanstack/ai-client': minor
'@tanstack/ai-react': minor
'@tanstack/ai-solid': minor
'@tanstack/ai-preact': minor
'@tanstack/ai-vue': minor
'@tanstack/ai-octane': minor
'@tanstack/ai-remix': minor
'@tanstack/ai-svelte': minor
'@tanstack/ai-angular': minor
---

Export `StreamHttpError` from `@tanstack/ai-client` and re-export it from the framework packages. The fetch and XHR chat transports throw this class when the response status is not 2xx. It has `status`, and `retryAfterMs` when the response has a valid `Retry-After` header. Import it to check the status with `instanceof` in `onError` instead of parsing the error message.
