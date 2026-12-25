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

# @tanstack/ai-isolate-psychoscript

Run TanStack AI Code Mode with [PsychoScript](https://psychoscript.com/) on Node.js 24+ or Bun 1.4+. This experimental driver uses JavaScript and needs no WASM or native addons.

**Use this driver only where you accept the risk of host memory exhaustion.** It cannot enforce Code Mode's `memoryLimit`. A single regular expression can block the host past the timeout. For hostile workloads, use [process isolation](https://tanstack.com/ai/latest/docs/code-mode/code-mode-process-isolation).

## Setup

```sh
pnpm add @tanstack/ai @tanstack/ai-code-mode @tanstack/ai-isolate-psychoscript
```

```ts
import { createPsychoScriptIsolateDriver } from '@tanstack/ai-isolate-psychoscript'

const driver = createPsychoScriptIsolateDriver({
  allowUnboundedMemory: true,
  timeout: 30_000,
  maxOutputBytes: 1_000_000,
  maxToolCalls: 100,
})
```

Pass `driver` to `createCodeMode`. The example shows the default budgets. The shorter of the two timeouts applies.

## Protect your tools

- Expose only tools the caller may use without approval. Check permissions and validate input inside each tool.
- Limit each tool response and set a deadline. Cancellation stops the interpreter. It cannot undo side effects or stop every pending tool.
- Return JSON data. The driver hides tool exceptions from the program. Code Mode events can still include inputs, results and error messages.
- Treat console logs and results as untrusted. The driver rejects truncated output. The output budget does not limit intermediate allocations or tool traffic.

## Suspension experiment

Run `pnpm test:lib` in this package to try [the snapshot test](./tests/resume.test.ts). A fresh runtime resumes a pending read with the same call key. Completed work runs once.

The driver exposes no snapshot API. The experiment marks only the read as safe to repeat. A production service would need to authenticate snapshots, protect their contents, bind them to a user and build, and check permissions again before replay.
