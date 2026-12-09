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

# @tanstack/ai-sandbox-floo

Floo sandbox provider for [TanStack AI](https://tanstack.com/ai). Runs harness
adapters inside isolated [Floo](https://getfloo.com) cloud sandboxes through
the uniform `SandboxHandle`: a microVM attaches only while a command runs,
and the sandbox keeps its files, env and id between machines. The provider
talks to the Floo sandbox REST API with the global `fetch`, so it adds no
SDK dependency.

## Install

```bash
npm install @tanstack/ai @tanstack/ai-sandbox @tanstack/ai-sandbox-floo
```

## Usage

```ts
import {
  defineSandbox,
  defineWorkspace,
  withSandbox,
} from '@tanstack/ai-sandbox'
import { flooSandbox } from '@tanstack/ai-sandbox-floo'

const sandbox = defineSandbox({
  id: 'agent',
  provider: flooSandbox({
    apiKey: process.env.FLOO_KEY,
  }),
  workspace: defineWorkspace({ source: { type: 'none' } }),
})

// Then pass `withSandbox(sandbox)` as chat() middleware.
```

The API key falls back to the `FLOO_KEY` environment variable when `apiKey`
is omitted (`FLOO_API_KEY` is also accepted, matching the floo-sandbox
Python SDK).

### End-to-end example

Using the provider directly through the uniform `SandboxHandle` (no harness /
`chat()` involved):

```ts
import { flooSandbox } from '@tanstack/ai-sandbox-floo'

const provider = flooSandbox()
const sbx = await provider.create({})
try {
  await sbx.fs.write('/workspace/hello.txt', 'hello from floo')
  console.log(await sbx.fs.read('/workspace/hello.txt'))

  const run = await sbx.process.exec('node --version')
  console.log('node', run.stdout.trim(), '(exit', run.exitCode, ')')
} finally {
  await sbx.destroy()
}
```

## Configuration

| Option      | Default                  | Notes                                                                                     |
| ----------- | ------------------------ | ----------------------------------------------------------------------------------------- |
| `apiKey`    | `FLOO_KEY`               | Floo API key. `FLOO_API_KEY` is accepted as a fallback.                                   |
| `apiUrl`    | `https://api.getfloo.com/v1` | API base URL, including the `/v1` prefix.                                             |
| `orgId`     | none                     | Org id, sent as the `X-Floo-Org-Id` header. Defaults server-side to your most recent org. |
| `app`       | `tanstack-ai`            | App in the org that sandboxes belong to. Floo creates it if the org has none by that name. |
| `timeoutMs` | `600_000` (10 min)       | Sandbox lifetime. Floo takes it in seconds, at most 24 h.                                 |
| `workdir`   | `/home/user/workspace`   | Where the `/workspace` virtual root maps.                                                 |
| `tags`      | none                     | Extra tags on every created sandbox. The deterministic sandbox id from `ensure()` is always stored under `tanstack-ai-key`. |

## Capabilities

| Capability            | Supported | Notes                                                                                          |
| --------------------- | --------- | ---------------------------------------------------------------------------------------------- |
| `fs`                  | Yes       | Text writes use the native Floo files endpoint; reads, lists and stats are exec-backed shell calls. Byte writes ride as base64 through exec, so they stay byte-exact. |
| `exec`                | Yes       | Separate `stdout` and `stderr` plus an exit code from the REST exec endpoint. Per-command `cwd` uses the endpoint's `workdir` field and env rides in argv (`env K=V ...`), never in the command string. |
| `env`                 | Yes       | Create-time `env` plus a per-command overlay.                                                  |
| `ports`               | No        | Floo sandboxes do not expose public ports, so `ports.connect` throws `UnsupportedCapabilityError`. |
| `snapshots`           | No        | The REST API has no sandbox snapshot endpoint.                                                |
| `durableFilesystem`   | Yes       | Files live in the sandbox's workspace and persist across commands and attached machines until the sandbox ends. |
| `backgroundProcesses` | No        | The REST exec endpoint is blocking only, so `spawn` throws `UnsupportedCapabilityError`.      |
| `writableStdin`       | No        | A consequence of no `spawn`.                                                                   |
| `killableProcesses`   | No        | A consequence of no `spawn`.                                                                   |
| `networkPolicy`       | Yes       | `policy.capabilities.network: 'deny'` maps to Floo's `block_network` at create time.          |
| `fork`                | No        | The REST API has no fork endpoint.                                                             |

`resume(id)` reconnects to a live sandbox. The REST API has no get-sandbox
endpoint, so resume probes the id with a trivial exec: an ended or expired
sandbox answers 404 and resume resolves `null`; any other error (auth,
transport) surfaces instead of silently creating a duplicate.
