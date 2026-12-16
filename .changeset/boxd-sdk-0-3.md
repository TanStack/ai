---
'@tanstack/ai-sandbox-boxd': patch
---

Use `@boxd-sh/sdk` 0.3. The public API does not change.

- `exec()` and `spawn()` give the working directory to the SDK's `cwd` option. If that directory does not exist, no part of the command runs. Before, a command like `a; b` ran `b` in the home directory.
- An env var name that is not a shell variable name (letters, digits and `_`) now fails before the command runs.
- The SDK also reads `BOXD_REGION` to pick the region of machines and snapshots.
