---
'@tanstack/ai-bedrock': patch
---

Fix Bedrock Converse requests that failed with newer AWS SDK versions when a tool schema or a tool input has a key named `__proto__`. The newer SDK sends the request body as bytes, and the adapter accepted only a string.
