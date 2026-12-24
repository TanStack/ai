---
'@tanstack/openai-base': patch
'@tanstack/ai-openai': patch
'@tanstack/ai-bedrock': patch
'@tanstack/ai-byteplus': patch
'@tanstack/ai-cloudflare': patch
'@tanstack/ai-grok': patch
'@tanstack/ai-groq': patch
'@tanstack/ai-llmgateway': patch
'@tanstack/ai-lovable': patch
'@tanstack/ai-neon': patch
'@tanstack/ai-vercel-gateway': patch
'@tanstack/ai-zai': patch
---

The `openai` SDK dependency is now `^7.82.1`. Its types agree with the request body types generated from modelschemas, which include the `gif` and `svg` image output formats and `max_tool_calls`.
