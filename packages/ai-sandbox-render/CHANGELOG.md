# @tanstack/ai-sandbox-render

## 0.1.0

### Minor Changes

- [#1946](https://github.com/TanStack/ai/pull/1946) [`da1c59a`](https://github.com/TanStack/ai/commit/da1c59aeca7a4e2304e4f953b934b859caa50187) - Add `@tanstack/ai-sandbox-render`, a sandbox provider backed by
  [Render](https://render.com/docs/sandboxes) sandboxes through `@renderinc/sdk`.
  It implements the `SandboxProvider` / `SandboxHandle` contract: native file
  transfer for reads and writes, shell-backed `list`, `mkdir`, `remove`,
  `rename`, `exists` and a non-following `lstat`, commands with separate stdout
  and stderr, background processes, a shared env overlay, filesystem or
  runtime snapshots, snapshot cleanup through `deleteSnapshot`, resume by id, and an enforced `deny-all` network policy.

  `killableProcesses` is `true` and measured against a real sandbox: every
  command records its process group, and `kill()` or an aborted `signal` sends
  the requested signal (`TERM` by default) to the group from a second command,
  then `KILL` after 2 s. `ports`,
  `writableStdin` and `fork` are `false`.

### Patch Changes

- [#2425](https://github.com/TanStack/ai/pull/2425) [`eda18d1`](https://github.com/TanStack/ai/commit/eda18d1f404f31da58672d9a4572833b3a7ac67d) - A kill no longer waits 2 seconds for a process group that has only dead members. In a sandbox with no init process, a killed child stays in the process table until a process reaps it, and the wrapper counted it as running. It now reads `/proc` and counts only members that still run.

- Updated dependencies []:
  - @tanstack/ai-sandbox@1.7.2
