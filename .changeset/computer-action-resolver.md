---
'@tanstack/ai': minor
'@tanstack/ai-computer-use': minor
---

Answer routine computer-use turns with your own fast code.

- `@tanstack/ai`: new `onBeforeModelCall` middleware hook. It runs before each model call. Return `{ text }` or `{ toolCalls }` to answer the call without the model. `chat()` sends the turn as the chunks of a model call, counts it as an iteration, and sets `metadata.tanstack.answeredBy` on its `RUN_FINISHED`.
- `@tanstack/ai-computer-use`: new `actionResolver` and `maxResolvedTurns` options on `createComputerUse`. The resolver gets the latest screenshot and returns one action, or `undefined` to let the model take the turn. After an action that changes the page, the model takes the next turn. Works with the OpenAI, Anthropic and Gemini adapters.
