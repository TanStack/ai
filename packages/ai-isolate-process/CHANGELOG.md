# @tanstack/ai-isolate-process

## 0.1.0

### Minor Changes

- [#2348](https://github.com/TanStack/ai/pull/2348) [`92ee623`](https://github.com/TanStack/ai/commit/92ee623abaed13aace6b0ede222fd1e9b911614d) - Add `@tanstack/ai-isolate-process`, a Code Mode isolate driver that runs each execution in its own single-use Node.js process. The process runs another isolate driver (QuickJS by default) with an empty environment, and your tools stay in your server process. A hang, a crash, or a memory bomb in the generated code stops one child process and not your server. On Linux, the `linux` option runs each child under its own user id.

### Patch Changes

- Updated dependencies [[`9c1584d`](https://github.com/TanStack/ai/commit/9c1584db1eac57ec4d7c67e0af57cfd29a6b1a6c)]:
  - @tanstack/ai-isolate@1.2.0
  - @tanstack/ai-isolate-quickjs@1.1.1
