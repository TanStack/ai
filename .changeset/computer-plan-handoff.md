---
'@tanstack/ai-computer-use': minor
---

When predictive execution makes no edits, for example because a requested app is not running, the task now continues with the screen tools instead of stopping.

Without `execution.self`, a plan skips a picker that asks for "me", finishes the other steps and names the skipped picker in its result.

`createComputerUse` calls `driver.warmup()` on a shared driver when you create it.

A driver can set `volatileRegions` for screen areas that change on their own. With `guardScreenshots`, a change there no longer fails the action, but pointer input into that area does until the next screenshot. Planner prompts now state that tab switches, fills and picker choices are part of the plan, so the planner asks for screen tools less often.

With `guardScreenshots`, a changed screen no longer fails the action. The action does not run, and the tool returns the screen as it is now with a note, so the model can act again. A color change of 2 levels or less per channel does not count as a change.
