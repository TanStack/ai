---
'@tanstack/ai-computer-use': minor
---

Set `guardScreenshots: 'target'` to let an action run after a small screen change, such as a spinner or a text cursor. A click, move or scroll does not run if the screen changed near its point. No action runs if more than half of the screen changed.

Predictive execution now uses `'target'` by default. Before, any changed pixel outside the menu bar stopped each action, so a task on a real desktop did not finish.
