---
'@tanstack/ai-bedrock': patch
'@tanstack/ai-anthropic': patch
'@tanstack/ai': patch
---

Structured output with `createBedrockConverse` now works on Claude models that reject a forced tool, such as Opus 5.5 and Sonnet 5.6. These models are not in the Bedrock catalog yet, so `bedrockText` still throws for them. The adapter sends the schema as Bedrock's JSON Schema output format. Before, each call failed with a 400. `toolChoice` also falls back to `auto` on Opus 5.6, Sonnet 5.6, Fable 5.2, and Mythos 5.2.
