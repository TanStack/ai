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

# @tanstack/ai-isolate-daytona

Daytona sandbox driver for TanStack AI Code Mode.

This package runs generated JavaScript or TypeScript in a caller-provided Daytona sandbox and keeps TanStack tool implementations in your host process. When generated code calls an `external_*` tool, the sandbox returns a `need_tools` payload, the host executes the matching `ToolBinding.execute` callbacks, and the driver replays the code with accumulated tool results until it completes.

## Installation

```bash
pnpm add @tanstack/ai-isolate-daytona @tanstack/ai-code-mode
```

If you use the official Daytona SDK to create sandboxes, install it in your app too:

```bash
pnpm add @daytona/sdk@^2.20.0
```

## Usage

```typescript
import { Daytona } from '@daytona/sdk'
import { createCodeMode } from '@tanstack/ai-code-mode'
import type { CodeModeTool } from '@tanstack/ai-code-mode'
import { createDaytonaIsolateDriver } from '@tanstack/ai-isolate-daytona'

declare const myServerTool: CodeModeTool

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

const { tool, systemPrompt } = createCodeMode({
  driver,
  tools: [myServerTool],
})
```

By default, Daytona deletes a v2 sandbox 5 minutes after it starts. Set `lifecyclePolicy.timeoutSeconds` to keep it longer.

The driver accepts any object with `runCode(...)` (Daytona v2) or `process.codeRun(...)` (Daytona v0). It does not require `@daytona/sdk` as a package dependency.

### Daytona v0

The driver also accepts a v0 sandbox. `@daytona/sdk` 2.x creates one with `daytona.v0`:

```typescript
import { Daytona } from '@daytona/sdk'
import { createDaytonaIsolateDriver } from '@tanstack/ai-isolate-daytona'

const daytona = new Daytona()
const sandbox = await daytona.v0.create({ language: 'typescript' })

const driver = createDaytonaIsolateDriver({ sandbox })
```

If you connect to a custom Daytona API URL, such as a self-hosted Daytona, install `@daytona/sdk@^0.244.0`. Then call `daytona.create()`. SDK 2.x connects only to Daytona Cloud.

## API

### `createDaytonaIsolateDriver(config)`

Creates an isolate driver that delegates Code Mode execution to a Daytona sandbox.

- `sandbox` (required): caller-owned Daytona sandbox, or an object with `runCode(code, options)` (v2) or `process.codeRun(code, params?, timeout?)` (v0)
- `timeout` (optional): total execution timeout across replay rounds, in milliseconds (default: `30000`)
- `maxToolRounds` (optional): maximum `need_tools` replay rounds per execution (default: `10`)

## Requirements

- A v2 sandbox runs the code on Deno, in a new kernel for each round. An image based on musl, such as Alpine, needs its own `deno`.
- Create a v0 sandbox with a language that can execute JavaScript (`typescript` or `javascript`).
- A program in a v2 sandbox can print at most 8 MiB, the result included.
- Tool inputs and outputs must be JSON-serializable.
- Sandbox lifecycle, network access, filesystem contents, secrets, and cleanup are owned by your application. Creating a Code Mode context does not create or delete a Daytona sandbox.

## How It Works

```text
Host process                         Daytona sandbox
------------                         ---------------
createCodeMode + tools
wrap generated code      --------->  runCode (v2) or process.codeRun (v0)
execute host tools       <---------  need_tools requests
replay with toolResults  --------->  continue execution
final result/logs        <---------  done or error envelope
```

The host process talks directly to the Daytona sandbox, while tool execution stays host-owned.

On a timeout or an abort, the driver stops the code in a v2 sandbox. A v0 `codeRun` cannot be canceled, so it continues in the sandbox until its own timeout.

## Validation

Run the package checks once the implementation files are present:

```bash
pnpm --filter @tanstack/ai-isolate-daytona test:lib
pnpm --filter @tanstack/ai-isolate-daytona test:types
pnpm --filter @tanstack/ai-isolate-daytona test:oxlint
pnpm --filter @tanstack/ai-isolate-daytona build
pnpm --filter @tanstack/ai-isolate-daytona test:build
```

Live Daytona validation should be gated on explicit credentials and sandbox setup in the implementation tests or a local smoke script.

```bash
DAYTONA_LIVE_TEST=1 DAYTONA_API_KEY=... pnpm --filter @tanstack/ai-isolate-daytona test:live
```

The live suite is skipped unless `DAYTONA_LIVE_TEST=1` and `DAYTONA_API_KEY` are both present. New Daytona accounts can create only GPU sandboxes on v0. With such an account, add `-t 'v2 live'` to run only the v2 tests.
