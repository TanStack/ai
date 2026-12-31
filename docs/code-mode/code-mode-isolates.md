---
title: Code Mode Isolate Drivers
id: code-mode-isolates
order: 4
description: "Pick the sandbox that runs Code Mode for your server: Node isolated-vm, PsychoScript, QuickJS WASM, QuickJS on Bun, a child process, Cloudflare Workers, Daytona, or E2B."
keywords:
  - tanstack ai
  - code mode
  - isolate driver
  - isolated-vm
  - quickjs
  - psychoscript
  - quickjs-bun
  - child process
  - bun
  - bun:ffi
  - cloudflare workers
  - daytona
  - e2b
  - sandbox
  - secure execution
---

Code Mode runs model-written code in a sandbox. The sandbox you can use depends on where the server runs.

An isolate driver is that sandbox. All drivers have the same `IsolateDriver` shape, so you change the driver in one line and keep the rest of your code.

## Pick a driver

| Your server runs on | Driver | Package |
| ------------------- | ------ | ------- |
| Node.js | `createNodeIsolateDriver()` | `@tanstack/ai-isolate-node` |
| Node.js or Bun without WASM or native addons | `createPsychoScriptIsolateDriver()` (experimental) | `@tanstack/ai-isolate-psychoscript` |
| Bun | `createQuickJSBunIsolateDriver()` | `@tanstack/ai-isolate-quickjs-bun` |
| A browser, the edge, or anywhere without native addons | `createQuickJSIsolateDriver()` | `@tanstack/ai-isolate-quickjs` |
| Node.js, when a hang or a crash in the code must not touch your server | `createProcessIsolateDriver()` | `@tanstack/ai-isolate-process` |
| Any server, with code that runs on Cloudflare | `createCloudflareIsolateDriver()` | `@tanstack/ai-isolate-cloudflare` |
| Any server, with code that runs in a full Linux sandbox | `createDaytonaIsolateDriver()` or `createE2BIsolateDriver()` | `@tanstack/ai-isolate-daytona` or `@tanstack/ai-isolate-e2b` |

Then give the driver to `createCodeMode`. This example uses QuickJS:

```typescript ignore
import { createCodeMode } from "@tanstack/ai-code-mode";
import { createQuickJSIsolateDriver } from "@tanstack/ai-isolate-quickjs";

const { tools, systemPrompt } = createCodeMode({
  driver: createQuickJSIsolateDriver(),
  tools: [fetchWeather],
});
```

Nothing else in your route changes.

## Compare the drivers

|                      | Node (`isolated-vm`)     | QuickJS (WASM)              | QuickJS Bun (`bun:ffi`)  | Cloudflare Workers             | Daytona                            | E2B | Child process (QuickJS) | PsychoScript (experimental) |
| -------------------- | ------------------------ | --------------------------- | ------------------------ | ------------------------------ | ---------------------------------- | --- | ------------------------ | --- |
| **Best for**         | Node.js servers          | Browsers, edge, portability | Bun servers              | Edge deployments on Cloudflare | Full remote Linux sandboxes        | Remote E2B sandboxes | Servers that run code from many users | Node.js or Bun without WASM |
| **Speed**            | Fast (V8 JIT)            | Slower (interpreted)        | Fast (native QuickJS)    | Fast (V8 on Cloudflare edge)   | Fast (native runtime, remote call) | Fast (native Node, remote call) | Starts a process for each run (a warm process removes most of the cost) | Interpreted JavaScript |
| **Native deps**      | Yes (C++ addon)          | None                        | None (TinyCC at runtime) | None                           | None                               | None | None | None |
| **Runs in a browser** | No                      | Yes                         | No (Bun only)            | N/A                            | No                                 | No | No | Untested |
| **Memory limit**     | Yes                      | Yes                         | Yes                      | N/A                            | No                                 | Yes | Yes | No |
| **Stack size limit** | N/A                      | Yes                         | Yes                      | N/A                            | N/A                                | N/A | Yes | No |
| **Setup**            | `pnpm add`               | `pnpm add`                  | `bun add`                | Deploy a Worker first          | Create or pass a Daytona sandbox   | Create or pass an E2B sandbox | `pnpm add` | `pnpm add` |

## Node.js driver

`@tanstack/ai-isolate-node` runs the code in a V8 isolate with the [`isolated-vm`](https://github.com/laverdet/isolated-vm) native addon. It is the fastest choice on a Node.js server.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-isolate-node
vue: @tanstack/ai-isolate-node
solid: @tanstack/ai-isolate-node
svelte: @tanstack/ai-isolate-node
preact: @tanstack/ai-isolate-node
angular: @tanstack/ai-isolate-node
vanilla: @tanstack/ai-isolate-node
octane: @tanstack/ai-isolate-node

<!-- ::end:tabs -->

The package needs Node.js 24 or later. Node.js 26 works too. `isolated-vm` is a native C++ addon with prebuilt binaries for macOS arm64, Linux x64, Linux arm64, and Windows x64. On other platforms it compiles from source.

```typescript
import { createNodeIsolateDriver } from '@tanstack/ai-isolate-node'

const driver = createNodeIsolateDriver({
  memoryLimit: 128, // MB
  timeout: 30_000, // ms
})
```

| Option        | Type      | Default | Description |
| ------------- | --------- | ------- | ----------- |
| `memoryLimit` | `number`  | `128`   | Largest heap for the V8 isolate, in MB. The execution stops if it goes over. |
| `timeout`     | `number`  | `30000` | Longest wall-clock time for one execution, in ms. |
| `skipProbe`   | `boolean` | `false` | Skips the compatibility probe for `isolated-vm`. If you made sure that the addon works on your Node.js version, you can set it. |

## PsychoScript driver (experimental)

Use `createPsychoScriptIsolateDriver()` to run Code Mode on Node.js 24+ or Bun 1.4+ without WASM or native addons.

**PsychoScript shares your server heap.** It ignores `memoryLimit`, including the 128 MB default. A single regular expression can block the server past the timeout. For untrusted users, choose [process isolation](./code-mode-process-isolation) or a remote sandbox.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-isolate-psychoscript
vue: @tanstack/ai-isolate-psychoscript
solid: @tanstack/ai-isolate-psychoscript
svelte: @tanstack/ai-isolate-psychoscript
preact: @tanstack/ai-isolate-psychoscript
angular: @tanstack/ai-isolate-psychoscript
vanilla: @tanstack/ai-isolate-psychoscript
octane: @tanstack/ai-isolate-psychoscript

<!-- ::end:tabs -->

```typescript
import { createPsychoScriptIsolateDriver } from "@tanstack/ai-isolate-psychoscript";

const driver = createPsychoScriptIsolateDriver({
  allowUnboundedMemory: true,
  timeout: 5_000,
  maxOutputBytes: 64_000,
  maxToolCalls: 10,
});
```

Pass `driver` to `createCodeMode`. The shorter of the driver and Code Mode timeouts applies. Each run gets a fresh set of limits.

- The driver rejects output that exceeds the byte limit. This limit covers the return value and console logs.
- After the call limit, the driver rejects further calls before they reach your tools. Parallel calls share the limit.
- Give each tool its own deadline and limit the data it returns. A tool can keep running after cancellation.

## QuickJS driver

`@tanstack/ai-isolate-quickjs` runs [QuickJS](https://bellard.org/quickjs/) compiled to WebAssembly. It has no native dependencies, so it runs anywhere JavaScript runs: Node.js, browsers, Deno, Bun, and Cloudflare Workers (with no separate Worker).

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-isolate-quickjs
vue: @tanstack/ai-isolate-quickjs
solid: @tanstack/ai-isolate-quickjs
svelte: @tanstack/ai-isolate-quickjs
preact: @tanstack/ai-isolate-quickjs
angular: @tanstack/ai-isolate-quickjs
vanilla: @tanstack/ai-isolate-quickjs
octane: @tanstack/ai-isolate-quickjs

<!-- ::end:tabs -->

```typescript
import { createQuickJSIsolateDriver } from '@tanstack/ai-isolate-quickjs'

const driver = createQuickJSIsolateDriver({
  memoryLimit: 128, // MB
  timeout: 30_000, // ms
  maxStackSize: 524288, // bytes (512 KiB)
  wasmLocation: '/assets/quickjs/emscripten-module.wasm',
})
```

| Option         | Type     | Default  | Description |
| -------------- | -------- | -------- | ----------- |
| `memoryLimit`  | `number` | `128`    | Largest heap for the QuickJS VM, in MB. |
| `timeout`      | `number` | `30000`  | Longest wall-clock time for one execution, in ms. |
| `maxStackSize` | `number` | `524288` | Largest call stack, in bytes (512 KiB). Increase it for deep recursion. Decrease it to stop runaway recursion sooner. |
| `wasmLocation` | `string` | none     | URL or path to load the QuickJS WASM binary from. If you leave it out, `quickjs-emscripten` uses its bundled binary. |

To host the WASM binary yourself, for example on a CDN, serve the synchronous release binary that `@jitl/quickjs-wasmfile-release-sync/wasm` exports. Then set `wasmLocation` to its URL. For a URL on another origin, configure the host to allow cross-origin requests.

QuickJS interprets JavaScript and does not JIT-compile it. Code with heavy computation runs slower than on the Node driver. Most generated scripts spend their time on `external_*` calls, so the difference is small.

## QuickJS Bun driver

`@tanstack/ai-isolate-quickjs-bun` runs QuickJS natively on [Bun](https://bun.sh/) through `bun:ffi`, with the [`quickjs-bun`](https://github.com/superpowerdotcom/quickjs-bun) package. Bun compiles the QuickJS C sources one time per process with its embedded TinyCC. You need no native dependencies and no build step. On Bun, it is the fastest sandbox for Code Mode.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-isolate-quickjs-bun
vue: @tanstack/ai-isolate-quickjs-bun
solid: @tanstack/ai-isolate-quickjs-bun
svelte: @tanstack/ai-isolate-quickjs-bun
preact: @tanstack/ai-isolate-quickjs-bun
angular: @tanstack/ai-isolate-quickjs-bun
vanilla: @tanstack/ai-isolate-quickjs-bun
octane: @tanstack/ai-isolate-quickjs-bun

<!-- ::end:tabs -->

The driver needs Bun 1.4.0 or later. On Node.js, it throws an error when it creates a context, so use the Node or QuickJS WASM driver there. On Windows, set the `QUICKJS_BUN_NATIVE_LIBRARY` environment variable to a prebuilt QuickJS dynamic library.

```typescript
import { createQuickJSBunIsolateDriver } from '@tanstack/ai-isolate-quickjs-bun'

const driver = createQuickJSBunIsolateDriver({
  memoryLimit: 128, // MB
  timeout: 30_000, // ms
  maxStackSize: 524288, // bytes (512 KiB)
})
```

| Option         | Type     | Default  | Description |
| -------------- | -------- | -------- | ----------- |
| `memoryLimit`  | `number` | `128`    | Largest heap for the QuickJS runtime, in MB. |
| `timeout`      | `number` | `30000`  | Longest wall-clock time for one execution, in ms. |
| `maxStackSize` | `number` | `524288` | Largest call stack, in bytes (512 KiB). Increase it for deep recursion. Decrease it to stop runaway recursion sooner. |
| `maxToolCalls` | `number` | `1000`   | Most host tool calls in one execution. It stops untrusted code that fans out, for example `Promise.all` over a huge array. If the code goes over, the sandbox throws an error that the code can catch. |

On Bun, use this driver and not the WASM one. The asyncify bridge of `quickjs-emscripten` is not reliable for async tool calls under Bun.

## Cloudflare Workers driver

`@tanstack/ai-isolate-cloudflare` runs the code in a [Cloudflare Worker](https://workers.cloudflare.com/). Your server sends the code to the Worker over HTTP. When the code calls a tool, the Worker asks your server, and your server runs the tool. Your tools stay on your server.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-isolate-cloudflare
vue: @tanstack/ai-isolate-cloudflare
solid: @tanstack/ai-isolate-cloudflare
svelte: @tanstack/ai-isolate-cloudflare
preact: @tanstack/ai-isolate-cloudflare
angular: @tanstack/ai-isolate-cloudflare
vanilla: @tanstack/ai-isolate-cloudflare
octane: @tanstack/ai-isolate-cloudflare

<!-- ::end:tabs -->

1. Add a `wrangler.toml` to your Worker project:

```toml
# wrangler.toml
name = "code-mode-worker"
main = "src/worker.ts"
compatibility_date = "2026-05-01"
compatibility_flags = ["nodejs_compat"]

[[worker_loaders]]
binding = "LOADER"
```

2. Add the Worker entry. The package exports a ready-made Worker:

```typescript
// src/worker.ts
export { default } from '@tanstack/ai-isolate-cloudflare/worker'
```

3. Run `wrangler dev` to test locally on `http://localhost:8787`, or run `wrangler deploy`.

4. Point the driver at the Worker URL:

```typescript
import { createCloudflareIsolateDriver } from '@tanstack/ai-isolate-cloudflare'

const driver = createCloudflareIsolateDriver({
  workerUrl: 'https://my-code-mode-worker.my-account.workers.dev',
  authorization: process.env.CODE_MODE_WORKER_SECRET,
  timeout: 30_000,
  maxToolRounds: 10,
})
```

| Option          | Type     | Default | Description |
| --------------- | -------- | ------- | ----------- |
| `workerUrl`     | `string` | none    | Required. The full URL of the Worker. |
| `authorization` | `string` | none    | A value that the driver sends as the `Authorization` header on each request. |
| `timeout`       | `number` | `30000` | Longest wall-clock time for the full execution, tool round trips included, in ms. |
| `maxToolRounds` | `number` | `10`    | Most tool-call rounds in one execution. It stops code that calls tools in a loop. |

> [!WARNING]
> The Worker runs any code that it gets. Protect the Worker with authentication, rate limits, and an allowed-origin list before you deploy it. The ready-made Worker does not check the `Authorization` header, so check it in your own Worker or use Cloudflare Access.

The `worker_loader` binding works with `wrangler dev` on the Workers Free plan. To deploy, or to run `wrangler dev --remote`, you need the Workers Paid plan.

## Daytona driver

`@tanstack/ai-isolate-daytona` runs the code in a [Daytona](https://www.daytona.io/) sandbox that your app creates. Your tools stay in your server process. The sandbox gets only the wrapped code and the tool results.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-isolate-daytona @daytona/sdk@^2.20.0
vue: @tanstack/ai-isolate-daytona @daytona/sdk@^2.20.0
solid: @tanstack/ai-isolate-daytona @daytona/sdk@^2.20.0
svelte: @tanstack/ai-isolate-daytona @daytona/sdk@^2.20.0
preact: @tanstack/ai-isolate-daytona @daytona/sdk@^2.20.0
angular: @tanstack/ai-isolate-daytona @daytona/sdk@^2.20.0
vanilla: @tanstack/ai-isolate-daytona @daytona/sdk@^2.20.0
octane: @tanstack/ai-isolate-daytona @daytona/sdk@^2.20.0

<!-- ::end:tabs -->

You need `@daytona/sdk` only if your app creates the sandboxes with the official Daytona SDK.

Set `DAYTONA_API_KEY` in your server environment. Then create a sandbox and give it to the driver:

```typescript
import { Daytona } from '@daytona/sdk'
import { createDaytonaIsolateDriver } from '@tanstack/ai-isolate-daytona'

const daytona = new Daytona()
const sandbox = await daytona.v2.create({
  createTimeoutSeconds: 45, // throw if the sandbox does not start in time
  lifecyclePolicy: { timeoutSeconds: 3600 }, // delete the sandbox after 1 hour
})

const driver = createDaytonaIsolateDriver({
  sandbox,
  timeout: 30_000,
  maxToolRounds: 10,
})
```

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `sandbox` | `DaytonaV2SandboxLike` or `DaytonaSandboxLike` | none | Required. A Daytona sandbox that you own, or any object with `runCode(code, options)` (v2) or `process.codeRun(code, params?, timeout?)` (v0). |
| `timeout` | `number` | `30000` | Longest wall-clock time for the full execution, replay rounds included, in ms. |
| `maxToolRounds` | `number` | `10` | Most tool callback rounds between the sandbox and your server. It stops code that asks for tools in a loop. |

Your app owns the sandbox lifecycle, file system, network, cleanup, and secret policy. A Code Mode context does not create or delete a Daytona sandbox.

A v2 sandbox has these rules:

- **Lifetime.** By default, Daytona deletes the sandbox 5 minutes after it starts, also when it is busy. Set `lifecyclePolicy.timeoutSeconds` to keep it longer.
- **Runtime.** The code runs on Deno, in a new kernel for each round. A kernel takes 1 to 2 seconds to start, and `timeout` includes this time.
- **Image.** The default image works. An image based on musl, such as Alpine, needs its own `deno`.
- **Output.** Daytona keeps the last 8 MiB of output. If a program returns more, the execution fails.

### Use a Daytona v0 sandbox

The driver also accepts a v0 sandbox. `@daytona/sdk` 2.x creates one with `daytona.v0`:

```typescript
import { Daytona } from '@daytona/sdk'
import { createDaytonaIsolateDriver } from '@tanstack/ai-isolate-daytona'

const daytona = new Daytona()
const sandbox = await daytona.v0.create({ language: 'typescript' })

const driver = createDaytonaIsolateDriver({ sandbox })
```

If you connect to a custom Daytona API URL, such as a self-hosted Daytona, install `@daytona/sdk@^0.244.0`. Then call `daytona.create()`. SDK 2.x connects only to Daytona Cloud.

## E2B driver

`@tanstack/ai-isolate-e2b` runs the code as a `node` process in an [E2B](https://e2b.dev/) sandbox that your app creates. Your tools stay in your server process. The code runs one time, from start to finish.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-isolate-e2b e2b
vue: @tanstack/ai-isolate-e2b e2b
solid: @tanstack/ai-isolate-e2b e2b
svelte: @tanstack/ai-isolate-e2b e2b
preact: @tanstack/ai-isolate-e2b e2b
angular: @tanstack/ai-isolate-e2b e2b
vanilla: @tanstack/ai-isolate-e2b e2b
octane: @tanstack/ai-isolate-e2b e2b

<!-- ::end:tabs -->

Set `E2B_API_KEY` in your server environment. Then create a sandbox and give it to the driver:

```typescript
import { Sandbox } from 'e2b'
import { createE2BIsolateDriver } from '@tanstack/ai-isolate-e2b'

const sandbox = await Sandbox.create()

const driver = createE2BIsolateDriver({
  sandbox,
  timeout: 30_000,
})
```

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `sandbox` | `E2BSandboxLike` | none | Required. The E2B sandbox that runs the code, for example from `Sandbox.create()`. A sandbox from `@e2b/code-interpreter` also works. |
| `timeout` | `number` | `30000` | Longest time for one execution, tool calls included, in ms. |

The `memoryLimit` of `createCodeMode` sets the heap limit of the `node` process.

Your app owns these parts:

- **The sandbox lifecycle.** A context does not create, pause, or kill the sandbox.
- **Who shares a sandbox.** All executions in one sandbox see the same files and network. Use one sandbox for each user or trusted scope.
- **Secrets.** The driver sends no API key or server environment into the sandbox.

## Child process driver

`@tanstack/ai-isolate-process` runs each execution in its own Node.js process. The process runs another driver (QuickJS by default). Your tools stay in your server process.

If the code hangs, crashes, or uses too much memory, the driver kills that one process. Your server keeps running.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-isolate-process
vue: @tanstack/ai-isolate-process
solid: @tanstack/ai-isolate-process
svelte: @tanstack/ai-isolate-process
preact: @tanstack/ai-isolate-process
angular: @tanstack/ai-isolate-process
vanilla: @tanstack/ai-isolate-process
octane: @tanstack/ai-isolate-process

<!-- ::end:tabs -->

The package needs Node.js 22.14 or later. It installs the QuickJS driver for you.

Create the driver one time and keep it. It keeps a child process ready, so call `close()` when the server shuts down:

```typescript
import { createProcessIsolateDriver } from '@tanstack/ai-isolate-process'

const driver = createProcessIsolateDriver({
  timeout: 30_000, // ms
  poolSize: 1,
  maxConcurrent: 8,
  maxToolCalls: 1000,
})

process.on('SIGTERM', () => {
  void driver.close().finally(() => process.exit(0))
})
```

| Option          | Type                              | Default                            | Description |
| --------------- | --------------------------------- | ---------------------------------- | ----------- |
| `engine`        | `{ module, export?, options? }`   | QuickJS                            | The driver that runs the code inside each child process. A package name resolves from `@tanstack/ai-isolate-process`. For any other module, pass a `file:` URL. `options` must be JSON. |
| `timeout`       | `number`                          | `30000`                            | Longest time for one execution, tool calls included, in ms. It applies only when a context gets no `timeout`. `createCodeMode` always gives one (default `30000`), so set `timeout` on `createCodeMode` instead. |
| `poolSize`      | `number`                          | `1`                                | Child processes that start ahead of time. A child that is ready saves the start time of a process. |
| `maxConcurrent` | `number`                          | `8`                                | Most executions at one time. Another execution fails with `ExecutorBusyError`. |
| `maxToolCalls`  | `number`                          | `1000`                             | Most tool calls in one execution. At the next call, the execution stops with `ToolCallLimitError`. |
| `linux`         | `{ uidBase, uidCount? }`          | none                               | Run each child under its own Linux user id. See [Code Mode Process Isolation](./code-mode-process-isolation). |
| `execArgv`      | `string[]`                        | Permission model, 128 MB V8 heap   | Node flags for the child process. Your array replaces the default flags. To keep the permission model, add `--permission` and the `--allow-fs-read` flags yourself. |
| `executorPath`  | `string`                          | Built in                           | The program that each child process runs. You need it only for a custom executor. |

The `memoryLimit` of `createCodeMode` goes to the engine. On Linux, the driver also stops a child that holds more than `memoryLimit` plus 256 MB.

On macOS and Windows, the driver does not check the memory of the child. Code that gets around the limit of the engine can use about 2 GB until the timeout. There, set a short `timeout` and a low `maxConcurrent`.

The driver does these things for each execution:

- It starts a new child process with an empty environment. No environment variable of your server reaches it. On Windows, Node adds 11 system variables, such as `PATH`, `USERNAME`, and `USERPROFILE`.
- It runs your tools in your server process. The child sends a tool name and JSON arguments, and gets JSON back. The child gets each tool result, so do not return a secret from a tool.
- It runs your tools on the event loop of your server. A tool that blocks the event loop also stops the timeout until it returns. Keep tools async.
- It stops the child 1 second after the `timeout`. This also stops code that the engine cannot interrupt, for example BigInt arithmetic or a regular expression that backtracks without end.
- It reads at most 32 MB in one message from the child, and checks the shape of each message. A bad message stops the execution.
- It kills the child when the execution ends. Nothing carries over to the next execution.

The driver turns on the Node.js [permission model](https://nodejs.org/api/permissions.html) in the child. The child can read the engine and its dependencies. It cannot write files or start processes. The permission model is a second line of defense, not a security boundary.

Without the `linux` option, the child runs as the same user as your server. On Linux, a process with the same user can read the environment of your server through `/proc`, and often its memory too. Set `linux` to stop this.

A failed execution has one of these error names:

| Error name              | Meaning |
| ----------------------- | ------- |
| `TimeoutError`          | The code ran longer than `timeout`. |
| `MemoryLimitError`      | The code used more memory than `memoryLimit`, or the child ran out of memory. |
| `ToolCallLimitError`    | The code made more than `maxToolCalls` tool calls. |
| `ExecutorBusyError`     | `maxConcurrent` executions were already running. |
| `ProcessExecutionError` | The child did not start, exited without a result, or broke the message rules. |

Abort and dispose give `AbortError` and `DisposedError`, as in the other drivers.

## Advanced

### How the Node driver works

Each `execute_typescript` call creates a fresh V8 isolate. Your tools enter the isolate as async reference functions. When the code calls `external_myTool(...)`, the call crosses back into the host Node.js process, runs your tool, and returns the result. The driver captures the console output (`log`, `error`, `warn`, `info`) and returns it with the result. The isolate is destroyed after each call.

The first call to `createNodeIsolateDriver` runs a probe in a subprocess. The probe finds a native addon that does not match your Node.js version, which can otherwise crash the process with a segfault. If the probe fails, the driver throws an error that tells you to use the QuickJS driver or a supported Node.js version.

### How the QuickJS drivers work

The WASM driver runs the synchronous WASM build. It bridges your async tools through QuickJS promises, so the WASM stack does not suspend. All contexts share one WASM module.

The Bun driver gives each context its own native QuickJS runtime, with its own memory limit, stack size, and timeout. Contexts run independently.

On both drivers, a fatal error (out of memory, stack overflow) disposes of the VM and returns a structured error. With the Bun driver, create a fresh context after a fatal error.

### How the remote drivers call your tools

The Cloudflare and Daytona drivers use a request and response loop. Your server runs the tools:

```text
Driver (your server)              Worker or sandbox
--------------------              -----------------
Send: code + tool schemas  ---->  Run the code
                           <----  Return: needs tool X with args Y
Run tool X locally
Send: tool result          ---->  Continue
                           <----  Return: final result, or needs tool Z
...repeat until done...
```

Each round trip adds network latency. `maxToolRounds` stops runaway scripts and caps the number of hops. The driver collects the console output from all rounds and returns it in the final result.

Both drivers run the program again with the tool results from earlier rounds. Keep tool calls in a stable order. The driver matches each result to a call by position.

Use `try/catch` around an awaited tool call to handle a tool error. The program waits for the result before it runs the `catch` or `finally` block. If you use Cloudflare, redeploy the Worker after you update the package.

If you write a driver that replays code, use `wrapReplayCode(code, tools, toolResults)` from `@tanstack/ai-isolate`. Run the returned JavaScript in your sandbox. It returns `{ status, json }`. Send `json` to your server. For `need_tools`, run the requested tools and save each result by call ID. Repeat until you get `done` or `error`, or reach your round limit.

The E2B driver keeps one `node` process alive for the full execution:

```text
Driver (your server)                 E2B sandbox
--------------------                 -----------
Start one node process    --------->  Run the generated code
                          <---------  Tool call request (stdout)
Run the tool locally
Send the result (stdin)   --------->  Continue from the same point
                          <---------  Final result
```

Because the process does not replay, side effects in the sandbox happen one time, also when the code calls many tools. A file write and an HTTP request are examples of such side effects.

The E2B driver kills the process group on timeout, on `dispose()`, and after each execution. This includes processes that the code started, unless they moved to their own process group (`detached: true`). If the driver cannot confirm the kill after an execution, the result log records it, and the process can still run in the sandbox. `dispose()` does not throw. The sandbox template must have `node`, `setsid`, and `timeout`. The default E2B templates have them.

### How the child process driver works

The driver keeps a child process ready. When an execution starts, the driver sends the code and the names of your tools to the child. The child runs the code in its engine. Each tool call goes back to your server:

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

The code runs one time, from start to finish. It does not replay. The child never holds a tool, a credential, or an environment variable of your server.

### The `IsolateDriver` interface

All drivers implement this interface from `@tanstack/ai-code-mode`. Implement it yourself to build a custom driver, for example on Docker or a Deno subprocess:

```typescript ignore
import type { NormalizedError, ToolBinding } from '@tanstack/ai-code-mode'

interface IsolateDriver {
  createContext(config: IsolateConfig): Promise<IsolateContext>
}

interface IsolateConfig {
  bindings: Record<string, ToolBinding>
  timeout?: number
  memoryLimit?: number
}

interface IsolateContext {
  execute<T = unknown>(
    code: string,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionResult<T>>
  dispose(): Promise<void>
}

interface ExecutionResult<T = unknown> {
  success: boolean
  value?: T
  logs?: Array<string>
  error?: NormalizedError
}
```

Code Mode passes the abort signal of the tool call as `options.signal`. When it aborts, stop the run and return a failure. The built-in drivers do this:

- The Node, Cloudflare, E2B, child process, and QuickJS drivers stop the run at once. After an abort, the Node and QuickJS contexts are disposed, the same as after a timeout.
- The QuickJS on Bun driver stops the run between jobs. The context stays usable.
- The Daytona driver returns at once and starts no more tool rounds. It also stops the code in a v2 sandbox. The Daytona SDK cannot cancel a v0 `codeRun`, so a run that started continues in the sandbox until its `timeout`.
