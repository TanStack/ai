---
'@tanstack/ai-computer-use': minor
---

Set `maxResolvedActions` on `createComputerUse` or the `computerUse` plugin to let the resolver take more than one action before model review. The default stays at one. Each action gets a separate turn and screenshot. The `maxResolvedTurns` limit still applies.
