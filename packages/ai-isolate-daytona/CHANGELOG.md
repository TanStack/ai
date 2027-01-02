# @tanstack/ai-isolate-daytona

## 1.2.0

### Minor Changes

- [#2777](https://github.com/TanStack/ai/pull/2777) [`41c0b01`](https://github.com/TanStack/ai/commit/41c0b01186949d0ff65666cd9ae212b0069b7f69) - Run Code Mode in a Daytona v2 sandbox: pass the sandbox from `daytona.v2.create()` (`@daytona/sdk` 2.20 or later) to `createDaytonaIsolateDriver()`. On a timeout or an abort, the driver also stops the code in the v2 sandbox. v0 sandboxes work as before.

### Patch Changes

- [#2787](https://github.com/TanStack/ai/pull/2787) [`cd2622e`](https://github.com/TanStack/ai/commit/cd2622e90af639a66beaa6811caf9c91bfe79eae) - Send each tool the input it had when the Code Mode program called it. Before, a program that changed one object between calls sent the last values with every call. An input that JSON cannot hold, such as a `BigInt`, now fails inside the program, so `try/catch` works. A Daytona v0 run now ends when the program ends, also when a timer is still active. Deploy your Cloudflare Worker again to get this fix.

- Updated dependencies [[`cd2622e`](https://github.com/TanStack/ai/commit/cd2622e90af639a66beaa6811caf9c91bfe79eae)]:
  - @tanstack/ai-isolate@1.3.1

## 1.1.3

### Patch Changes

- [#2765](https://github.com/TanStack/ai/pull/2765) [`4d25618`](https://github.com/TanStack/ai/commit/4d2561846b5e3d5889eb42d5ada8d8de1e92dae3) - Add `wrapReplayCode` to `@tanstack/ai-isolate` for drivers that replay programs. Run the tools that a Code Mode program calls inside `try/catch`, in `Promise.allSettled()`, or without `await`, and give each call its own result when several calls run at the same time. Deploy your Cloudflare Worker again to get this fix.

- [#2746](https://github.com/TanStack/ai/pull/2746) [`1fff6ac`](https://github.com/TanStack/ai/commit/1fff6acf67c19dd93ce2af2b0448575a3986e5bb) - Print an error that a Code Mode program logs as `Error: message`, not as `{}`. In the Node and Cloudflare drivers, `console.log()` of a circular object no longer fails the program.

- [#2737](https://github.com/TanStack/ai/pull/2737) [`9911a6f`](https://github.com/TanStack/ai/commit/9911a6f2818cb12e1b644cda4fe13ecec1476a68) - Pass an empty object to the tool when Code Mode calls it without an argument, such as `await external_getUser()`

- Updated dependencies [[`4d25618`](https://github.com/TanStack/ai/commit/4d2561846b5e3d5889eb42d5ada8d8de1e92dae3)]:
  - @tanstack/ai-isolate@1.3.0

## 1.1.2

### Patch Changes

- [#2157](https://github.com/TanStack/ai/pull/2157) [`9c1584d`](https://github.com/TanStack/ai/commit/9c1584db1eac57ec4d7c67e0af57cfd29a6b1a6c) - Add `@tanstack/ai-isolate`, the engine-agnostic isolate base. It owns the contract every sandbox driver implements (`IsolateDriver`, `IsolateConfig`, `IsolateContext`, `ExecutionResult`, `NormalizedError`, `ToolBinding`) plus the shared `wrapCode` helper. These previously lived inside `@tanstack/ai-code-mode`, which forced every driver to depend on Code Mode just for the contract.

  Drivers (`quickjs`, `quickjs-bun`, `node`, `cloudflare`, `e2b`, `daytona`) now depend on `@tanstack/ai-isolate` instead of `@tanstack/ai-code-mode`. It is a regular dependency of each driver, so you install nothing extra. `@tanstack/ai-code-mode` re-exports the same types and `wrapCode`, so its public API is unchanged.

- Updated dependencies [[`9c1584d`](https://github.com/TanStack/ai/commit/9c1584db1eac57ec4d7c67e0af57cfd29a6b1a6c)]:
  - @tanstack/ai-isolate@1.2.0

## 1.1.1

### Patch Changes

- [#2170](https://github.com/TanStack/ai/pull/2170) [`24ad184`](https://github.com/TanStack/ai/commit/24ad184dba14bb31529f5c2b813b1c941f395c9a) - Pin `@daytona/sdk` to `^0.231.1` in the install command. The usage example calls `daytona.create()`, which `@daytona/sdk` 2.0 moves to `daytona.v0`, so an unpinned install breaks the example once 2.0 becomes the default.

- Updated dependencies []:
  - @tanstack/ai-code-mode@1.1.1

## 1.1.0

### Minor Changes

- [#1978](https://github.com/TanStack/ai/pull/1978) [`4caefd7`](https://github.com/TanStack/ai/commit/4caefd7cb6783766fb2bdb9d34d65b367624dd32) - When the `execute()` signal aborts, `execute()` returns an `AbortError` failure and starts no more tool rounds. The Daytona SDK cannot cancel a `codeRun`, so a run that already started continues in the sandbox until its own timeout.

### Patch Changes

- Updated dependencies [[`5f62940`](https://github.com/TanStack/ai/commit/5f62940bb15c871a205de70e4e6b58fbe5016960), [`4caefd7`](https://github.com/TanStack/ai/commit/4caefd7cb6783766fb2bdb9d34d65b367624dd32)]:
  - @tanstack/ai-code-mode@1.1.0

## 1.0.0

### Major Changes

- [#1840](https://github.com/TanStack/ai/pull/1840) [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e) - TanStack AI 1.0.0. This release removes every API that was deprecated in 0.x. Read the upgrade guide before you upgrade: https://tanstack.com/ai/latest/docs/migration/v1
  - Removed all `@deprecated` exports, options, fields, and type aliases. Each one has a replacement that already shipped in 0.x.
  - Removed `addToolApprovalResponse()` from `ChatClient` and every chat hook. Resolve the bound `tool-approval` interrupt with `resolveInterrupt` instead. The devtools event `tools:approval:responded` is also removed.
  - Removed the old wire formats: the CUSTOM `approval-requested` and `tool-input-available` events, the `[DONE]` SSE line, the `data` copy of `forwardedProps`, pre-binding interrupt descriptors and their `approval_required` and `client_tool_input` reasons, and the STEP events that adapters sent next to `REASONING_*` events. Use a 1.0 client with a 1.0 server.
  - Removed the `toolName` alias from `TOOL_CALL_START` chunks. Read `toolCallName` instead.
  - `threadId` is now required on `useChat` and every other chat hook, `ChatClient`, the generation hooks and clients, `chat()`, `summarize()`, the generation functions, `codeModeWithSnippets()`, `selectRelevantSnippets()`, `CompactionContext`, and `SummarizeInput`. TanStack AI no longer makes a thread id for you. Pass a stable id for each conversation. `createChatHook` factory options no longer take `threadId`: pass it on each hook call. Octane generation hooks take `threadId` instead of `id`. `@tanstack/ai-sandbox` removes `resolveDurableThreadId` and `DurableThreadIdRequiredError`.
  - The published `@tanstack/ai-octane/ui` types are now strict. `UI.Messages`, `UI.Message`, `UI.Part`, and `UI.Interrupts` type their render children. `ToolProps` types `part.input` and `part.output` for the named tool. `toolsComponents` and `interruptsComponents` are required when the chat options declare tools or named interrupts. Code that relied on the old loose types can fail to compile.
  - A connection adapter's `connect()` and `send()` need the run context (with `threadId`) as their fourth argument. `ChatClient` and the generation clients pass it.
  - `@tanstack/ai-sandbox`: `createToolBridgeCore()`, `startHostToolBridge()`, a `ToolBridgeProvisioner`, and `executeHostTool()` take a required `threadId`. Bridged tools get it in their context.
  - `@tanstack/ai-sandbox`: the harness tool bridge and `executeHostTool()` refuse a tool with `needsApproval`. Before, the tool ran with no approval. Remove `needsApproval`, or run the tool with an HTTP adapter.
  - `stream()` and `rpcStream()` pass the AG-UI `RunAgentInput` for the run as the fourth factory argument, the same body the HTTP adapters send. Read it on the server with `chatParamsFromRequestBody()` or `generationParamsFromBody()`, so `threadId`, `runId`, and interrupt `resume` reach a server function. `RunAgentInput` is exported from `@tanstack/ai/client`.
  - A generation `fetcher` gets `threadId` and `runId` in its second argument, next to `signal` and `headers`. Pass them to the server generation call.
  - `generationParamsFromBody()` and `generationParamsFromRequest()` read the generation input from `forwardedProps`. A server that reads `body.data` gets `undefined`. Read `body.forwardedProps` instead. They also require `threadId` and `runId` and return them as strings, the same as `chatParamsFromRequestBody()` and the AG-UI `RunAgentInput`. A body that holds only the input is rejected.
  - Removed the readers for data saved in old 0.x formats (old Cloudflare run-log records, a bare `UIMessage[]` from client persistence, artifact records without `blobKey`).
  - Removed provider models that are shut down.
  - `@tanstack/ai-react-ui`, `@tanstack/ai-solid-ui`, and `@tanstack/ai-vue-ui` get no 1.0 release. Import from `@tanstack/ai-react/ui`, `@tanstack/ai-solid/ui`, or `@tanstack/ai-vue/ui`.

### Patch Changes

- Updated dependencies [[`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e)]:
  - @tanstack/ai-code-mode@1.0.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`80ae825`](https://github.com/TanStack/ai/commit/80ae825b0f226d65312e2986aeb2e7d94e5b2def)]:
  - @tanstack/ai-code-mode@0.5.0

## 0.1.2

### Patch Changes

- [#1324](https://github.com/TanStack/ai/pull/1324) [`0a7b3c4`](https://github.com/TanStack/ai/commit/0a7b3c4393e9d3337637841aa73000d3fdabc58b) - fix: mount workspace secrets as Daytona organization Secrets so values never land in the sandbox record or command strings

- Updated dependencies [[`53e2ec0`](https://github.com/TanStack/ai/commit/53e2ec082b40d8c3fcd09f408c29f0b895436198)]:
  - @tanstack/ai-code-mode@0.4.9

## 0.1.1

### Patch Changes

- Updated dependencies [[`0fb8263`](https://github.com/TanStack/ai/commit/0fb826321c9ba7bd5d8ba0062be2a00b6178726d)]:
  - @tanstack/ai-code-mode@0.4.0

## 0.1.0

### Minor Changes

- [#645](https://github.com/TanStack/ai/pull/645) [`8a159db`](https://github.com/TanStack/ai/commit/8a159db787b4fb35a64e8aa0fcfd6ea8a4876e0a) - Add the Daytona sandbox isolate driver for Code Mode.

### Patch Changes

- [#1071](https://github.com/TanStack/ai/pull/1071) [`ea9c077`](https://github.com/TanStack/ai/commit/ea9c07724bd6992480238a699fbb18835eab743e) - fix: publish internal dependency ranges as `^x.y.z` instead of exact pins

  Internal dependencies on other TanStack AI packages used `workspace:*` in
  `dependencies` and `peerDependencies`. pnpm rewrites that to an **exact** version
  at publish time, so a released package asked for e.g. `@tanstack/ai-utils@0.4.0`
  rather than `^0.4.0`.

  Two consequences for consumers:
  - **Duplicate copies.** An exact pin cannot dedupe. Installing a newer
    `@tanstack/ai` alongside a package pinned to the previous patch produced two
    copies in the tree, which breaks `instanceof` checks and module-level state,
    and inflates bundles.
  - **Unsatisfiable peers.** An exactly pinned `peerDependency` conflicts the
    moment the internal package ships its next patch, forcing consumers into
    overrides or `--legacy-peer-deps`.

  These fields now use `workspace:^`, which publishes as `^x.y.z`. Every package
  here is still `0.x`, so `^0.43.1` resolves to `0.43.x` only — patches dedupe
  cleanly and no breaking minor is ever pulled in.

  `devDependencies` deliberately keep `workspace:*`: they are never published, and
  `*` correctly means "always build against the local copy".

- Updated dependencies [[`b2b82e4`](https://github.com/TanStack/ai/commit/b2b82e4f88517c5b5c2d545810729cff7221c99e), [`ea9c077`](https://github.com/TanStack/ai/commit/ea9c07724bd6992480238a699fbb18835eab743e)]:
  - @tanstack/ai-code-mode@0.3.11
