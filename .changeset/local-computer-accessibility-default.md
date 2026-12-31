---
'@tanstack/ai-computer-local': minor
---

`localComputer()` now reads the controls and text of the foreground window on macOS and Windows by default. A planner can act without a screenshot. Set `accessibility: { readText: false }` to skip static text and field values, or `accessibility: false` to use only screenshots. If the native helper cannot start, the driver uses robotjs screenshots and no controls.

`realtime` is now on by default. Control checks start when `createComputerUse` is created or on the first read, and stop after 60 seconds idle. The macOS screen stream starts on the first screenshot and stops after 10 seconds without one. A stream screenshot waits until two frames match. Set `realtime: false` to capture each screenshot on demand.

On macOS, the menu bar is a volatile region, so a clock tick no longer fails the screenshot guard. On Windows, the driver reads the position and size of the taskbar and marks it as a volatile region.

On Windows, the driver reads no controls when the foreground window is on another monitor. On macOS and Windows, `type` fails when the element that gets keys is on another monitor, until the model clicks a window on the main display. A symbol keypress that the driver sends as text, such as Shift+8, fails in the same way. On macOS this includes Spotlight, which does not become the frontmost app. If the native helper does not compile or start, or macOS has not given the Accessibility permission, the driver logs one warning with the reason. While a session reads no controls, the realtime checks slow down from every 300 ms to every 5 seconds. The helper folder in the temp directory is removed when Node exits, or on the next start.

On Windows, a screenshot shows the whole main display when its scale is over 100%. Before, it showed only the top-left part, so a click from the screenshot missed its target. A single symbol key, such as `*`, is sent as text, so the keyboard layout cannot change it into another character.

On macOS and Windows, Shift and a US number-row or symbol key, such as Shift+8, is sent as its US symbol (`*`). Models press these chords for symbols, and on another keyboard layout the same keys type a different character.

On macOS, a fill with a line break in a Chrome rich text editor, such as the Linear issue description, now passes its check. Chrome reads each line break back with a zero-width space after it, so the check failed and a predictive plan stopped after that field.
