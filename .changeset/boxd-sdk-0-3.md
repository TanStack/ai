---
'@tanstack/ai-sandbox-boxd': patch
---

Use `@boxd-sh/sdk` 0.3. The exports and options do not change.

- `exec()` runs no part of a command when its `cwd` does not exist. Before, a command like `a; b` still ran `b`, in the home directory.
- An env var name that is not a shell variable name (letters, digits and `_`, not starting with a digit) now fails before the command runs.
- The SDK also reads `BOXD_REGION` to pick the region of machines and snapshots.
