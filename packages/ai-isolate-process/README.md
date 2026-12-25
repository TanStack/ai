<div align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="https://tanstack.com/api/readme/ai.png?theme=dark"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="https://tanstack.com/api/readme/ai.png"
    />
    <img
      src="https://tanstack.com/api/readme/ai.png"
      alt="TanStack AI"
      width="900"
    />
  </picture>
</div>

<br />

# @tanstack/ai-isolate-process

Child-process driver for TanStack AI Code Mode.

Run the TypeScript that the model writes in a Node.js process of its own. If the code hangs, crashes, or uses too much memory, the driver kills that one process. Your server keeps running, and your tools stay in your server process.

The process runs another driver. The default is [`@tanstack/ai-isolate-quickjs`](https://www.npmjs.com/package/@tanstack/ai-isolate-quickjs).

## Installation

```bash
pnpm add @tanstack/ai-isolate-process @tanstack/ai-code-mode
```

The package needs Node.js 22.14 or later. It installs the QuickJS driver for you. We tested it on Linux, macOS, and Windows.

## Usage

Create the driver one time and keep it. It keeps a child process ready, so call `close()` when the server shuts down.

```typescript
import { createCodeMode } from '@tanstack/ai-code-mode'
import type { CodeModeTool } from '@tanstack/ai-code-mode'
import { createProcessIsolateDriver } from '@tanstack/ai-isolate-process'

declare const myServerTool: CodeModeTool

const driver = createProcessIsolateDriver()

process.on('SIGTERM', () => {
  void driver.close().finally(() => process.exit(0))
})

const { tool, systemPrompt } = createCodeMode({
  driver,
  tools: [myServerTool],
})
```

Give `tool` and `systemPrompt` to `chat()`. The model can now run code in a child process.

## Options

- `engine` (optional): the driver that runs the code inside each child process, as `{ module, export?, options? }`. A function cannot cross a process boundary, so the child imports the module itself. A package name resolves from this package. For any other module, pass a `file:` URL. `options` must be JSON. The default is `createQuickJSIsolateDriver` from `@tanstack/ai-isolate-quickjs`.
- `timeout` (optional): the longest time for one execution, tool calls included, in milliseconds. The default is `30000`. It applies only when a context gets no `timeout`. `createCodeMode` always gives one (default `30000`), so set `timeout` on `createCodeMode` instead.
- `poolSize` (optional): child processes that start ahead of time. The default is `1`. Each one runs a single execution and is then replaced.
- `maxConcurrent` (optional): the most executions at one time. The default is `8`. Another execution fails with `ExecutorBusyError`.
- `maxToolCalls` (optional): the most tool calls in one execution. The default is `1000`. At the next call, the execution stops with `ToolCallLimitError`.
- `linux` (optional): run every child process under its own Linux user id. See [Linux: a user id for each execution](#linux-a-user-id-for-each-execution).
- `execArgv` (optional): Node flags for the child process. The default turns on the permission model and caps the V8 heap at 128 MB. Your array replaces the default flags. To keep the permission model, add `--permission` and the `--allow-fs-read` flags yourself.
- `executorPath` (optional): the program that each child process runs. You need it only for a custom executor.

The `memoryLimit` of `createCodeMode` goes to the engine. On Linux, the driver also stops a child that holds more than `memoryLimit` plus 256 MB.

On macOS and Windows, the driver does not check the memory of the child. Code that gets around the limit of the engine can use about 2 GB until the timeout. There, set a short `timeout` and a low `maxConcurrent`.

## What the driver does

- It starts each child process with an empty environment. No environment variable of your server reaches it. On Windows, Node adds 11 system variables, such as `PATH`, `USERNAME`, and `USERPROFILE`.
- Tools run in your server process. The child sends a tool name and JSON arguments, and gets JSON back. The child gets each tool result, so do not return a secret from a tool.
- Tools run on the event loop of your server. A tool that blocks the event loop also stops the timeout until it returns. Keep tools async.
- It stops the child 1 second after the `timeout`. This also stops code that the engine cannot interrupt, for example BigInt arithmetic or a regular expression that backtracks without end.
- It reads at most 32 MB in one message from the child and 256 MB in total, and checks the shape of each message. A bad message stops the execution.
- It kills the child when the execution ends. Nothing carries over to the next execution.

The child runs with the Node.js [permission model](https://nodejs.org/api/permissions.html). It can read the engine and its dependencies. It cannot write files or start processes. The permission model is a second line of defense, not a security boundary.

A failed execution has one of these error names:

| Error name              | Meaning                                                                       |
| ----------------------- | ----------------------------------------------------------------------------- |
| `TimeoutError`          | The code ran longer than `timeout`.                                           |
| `MemoryLimitError`      | The code used more memory than `memoryLimit`, or the child ran out of memory. |
| `ToolCallLimitError`    | The code made more than `maxToolCalls` tool calls.                            |
| `ExecutorBusyError`     | `maxConcurrent` executions were already running.                              |
| `ProcessExecutionError` | The child did not start, exited without a result, or broke the message rules. |
| `AbortError`            | The abort signal fired.                                                       |
| `DisposedError`         | The context or the driver was closed during the execution.                    |

## Linux: a user id for each execution

Without the `linux` option, the child runs as the same user as your server. On Linux, a process with the same user can read the environment of your server through `/proc`, and often its memory too. That matters only if the code gets out of its engine, but then it reaches your secrets.

With the option, each child gets a user id of its own:

```typescript
import { createProcessIsolateDriver } from '@tanstack/ai-isolate-process'

const driver = createProcessIsolateDriver({
  linux: { uidBase: 200000, uidCount: 50000 },
})
```

Then the code cannot read or signal your server or the other executions, and it cannot become root. Each child has no capabilities, no extra groups, and `no_new_privs`. After the run, the driver kills every process of that user id and deletes its files in `/tmp`, `/var/tmp`, and `/dev/shm`.

The server process needs the `CAP_SETUID`, `CAP_SETGID`, and `CAP_KILL` capabilities, and `setpriv`, `choom`, `prlimit`, and `nice` must be installed. The driver throws an error that names a missing capability. The docs page Code Mode Process Isolation shows how to set up the container, how to block the network for the executions, and what the option does not cover.

## How it works

```text
Your server (host)                  Child process
------------------                  -------------
Start a child process     ------->  Load the engine, say "ready"
Send: code + tool names   ------->  Run the code in the engine
                          <-------  Tool call: name + JSON arguments
Run the tool locally
Send the tool result      ------->  Continue from the same point
                          <-------  Final result
Kill the child process
```

The messages are JSON lines on the stdin and stdout of the child.

## Tests

```bash
pnpm nx run @tanstack/ai-isolate-process:test:lib
```

Nx builds the packages that the tests load first, for example the QuickJS driver. The tests start real child processes with the real QuickJS engine. They also run an executor that an attacker controls completely (`tests/fixtures/hostile-executor.mjs`), to check that the host survives any message it sends.

The Linux tests need a process that can switch user ids. They skip themselves everywhere else. To run them, start a container like the one in the docs, with the repository mounted and its dependencies installed for Linux:

```bash
pnpm --filter @tanstack/ai-isolate-process test:linux
```

Set `EXECUTOR_FIREWALL=1` when the container blocks the network for the executor user ids, and `EXECUTOR_UID_BASE` to move the range of user ids.
