# ts-code-mode-web

TanStack AI Code Mode web example using React and TanStack Start.

## Setup

### Prerequisites

- Node.js: the Node 24 version in the repo `.nvmrc` (Node 26 also works)
- pnpm@11.29.1

### Installation

```bash
pnpm install
```

### PsychoScript (experimental)

Run `CODE_MODE_DEFAULT_VM=psychoscript pnpm dev` to start with PsychoScript selected. In Database Demo or NPM/GitHub Chat, use **Isolate VM** to switch drivers. Enable Code Mode to see the picker.

Use this option for local testing. PsychoScript shares the server heap and ignores `memoryLimit`. A regular expression can block the server past the timeout. Outside development, set `CODE_MODE_DEFAULT_VM=psychoscript` at build and server startup to enable it.

### `isolated-vm` (native module)

`@tanstack/ai-isolate-node` depends on [`isolated-vm`](https://github.com/laverdet/isolated-vm), a native Node.js addon. It supports Node.js 24 and 26, with prebuilt binaries for macOS arm64, Linux x64, Linux arm64, and Windows x64. On these platforms there is no build step.

On a platform without a prebuilt binary, the first use of the `node` driver fails with an error like:

```
Error: No native build was found for platform=... arch=... runtime=node abi=...
    loaded from: .../isolated-vm
```

To fix it, compile the addon from source. You need a C++ toolchain (on macOS: `xcode-select --install`) and Python 3. From the monorepo root:

```bash
cd node_modules/.pnpm/isolated-vm@*/node_modules/isolated-vm && npx node-gyp rebuild
```

A successful build ends with `gyp info ok`. Rebuild after `pnpm install --force` or after a Node.js upgrade to a different ABI version. If the `node` driver is unavailable, this example falls back to the `quickjs` driver (see `src/lib/create-isolate-driver.ts`).

## Development

```bash
# Node (default) — Node isolate / PsychoScript / QuickJS WASM / Cloudflare drivers
pnpm dev   # http://localhost:3001

# Bun — native QuickJS via bun:ffi (@tanstack/ai-isolate-quickjs-bun)
pnpm dev:bun
# equivalent:
#   CODE_MODE_BUN=1 bun --bun vite dev --port 3001
```

### Bun mode (`CODE_MODE_BUN=1`)

When set (or when the process is Bun), this example:

1. Defaults the isolate VM to **`quickjs-bun`** (sidebar + server routes that call `createIsolateDriver()`)
2. Uses Nitro `preset: 'bun'` for the server build
3. Keeps client `resolve.conditions` **without** `bun` (required so TanStack Router hydrates — see router-core `isServer` dual package)

Optional overrides:

| Env                                                                         | Effect                                                       |
| --------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `CODE_MODE_BUN=1`                                                           | Bun defaults + Nitro bun preset (also set by `pnpm dev:bun`) |
| `CODE_MODE_DEFAULT_VM=node\|psychoscript\|quickjs\|quickjs-bun\|cloudflare` | Force default isolate regardless of Bun                      |

## Build

```bash
pnpm build

# Bun production build + run
pnpm build:bun
pnpm start:bun
```
