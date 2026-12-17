---
'@tanstack/ai-sandbox-boxd': minor
---

Use `@boxd-sh/sdk` 0.3. The options do not change.

- `exec()` runs no part of a command when its `cwd` does not exist. Before, a command like `a; b` still ran `b`, in the home directory.
- An env var name that is not a shell variable name (letters, digits and `_`, not starting with a digit) now fails before the command runs.
- `ports.connect()` sets boxd bot protection from `on` to `sleep_only`. In mode `on`, which boxd now uses by default, a server's request to the URL got a browser check instead of the port. `off` and `sleep_only` stay as they are.
- `destroy()` on a handle whose machine is already gone resolves, as the provider's `destroy()` already did.
- The SDK reads `BOXD_REGION` to pick the region. Keep it the same for as long as a machine lives. If it names no region, `resume()` and `destroy()` throw instead of treating the machine as gone.
- `BoxdClientLike` has an optional `machines.setBotProtection`. Without it, `connect()` logs a warning and leaves bot protection as it is.
