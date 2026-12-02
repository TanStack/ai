# @tanstack/ai-zai

## 0.2.0

### Minor Changes

- [#1937](https://github.com/TanStack/ai/pull/1937) [`35ad144`](https://github.com/TanStack/ai/commit/35ad144f4a09815f38d79f7815e2371705b170bc) - Add the Z.AI adapter. It drives Z.AI's OpenAI-compatible Chat Completions API through `@tanstack/openai-base` and ships the GLM-5 and GLM-4 model catalog (`glm-5.3`, `glm-5.3-flash`, and `glm-5.2` first), `createZAIText`/`zaiText`, `createZAISummarize`/`zaiSummarize`, the branded `zaiWebSearchTool`, and a `zaiByok` descriptor at `@tanstack/ai-zai/byok` so a browser-supplied key wins over `ZAI_API_KEY`.

  The adapter sets the coding-plan base URL when `coding: true` is passed. It sends `json_object` plus a schema system prompt because Z.AI rejects `json_schema`. Z.AI accepts a `tool_choice` of `auto` only, so `toolChoice: 'none'` sends no tools and `'required'` or a named tool warns once and falls back to `auto`. It streams `delta.reasoning_content` as AG-UI reasoning events.

### Patch Changes

- Updated dependencies [[`7d49d2c`](https://github.com/TanStack/ai/commit/7d49d2c8d5a4e821ec9149f650007ab74577b7a8)]:
  - @tanstack/ai@1.11.0
  - @tanstack/openai-base@1.1.3
