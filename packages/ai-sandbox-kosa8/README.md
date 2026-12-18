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

# @tanstack/ai-sandbox-kosa8

kosa8 sandbox provider for [TanStack AI](https://tanstack.com/ai). Runs harness
adapters inside sealed [kosa8](https://kosa8.com) Cloud Hypervisor microVMs
through the uniform `SandboxHandle`: a real filesystem, a shell, background
processes, preview URLs, snapshots, and forks. Each sandbox has its own kernel,
and egress is enforced on the host, outside the guest, so a process inside
cannot lift its own network policy.

## Install

```bash
npm install @tanstack/ai @tanstack/ai-sandbox @tanstack/ai-sandbox-kosa8
```

## Usage

```ts
import {
  defineSandbox,
  defineWorkspace,
  withSandbox,
} from '@tanstack/ai-sandbox'
import { kosa8Sandbox } from '@tanstack/ai-sandbox-kosa8'

const sandbox = defineSandbox({
  id: 'agent',
  provider: kosa8Sandbox({
    apiKey: process.env.KOSA8_API_KEY, // or set the env var and omit
    template: 'node',
    size: '2x4',
  }),
  workspace: defineWorkspace({ source: { type: 'none' } }),
})

// Then pass `withSandbox(sandbox)` as chat() middleware.
```

The API key falls back to the `KOSA8_API_KEY` environment variable when
`apiKey` is omitted, and the endpoint to `KOSA8_CLOUD_URL`. The key never goes
into the sandbox.

### End-to-end example

Using the provider directly through the uniform `SandboxHandle` (no harness /
`chat()` involved):

```ts
import { kosa8Sandbox } from '@tanstack/ai-sandbox-kosa8'

const provider = kosa8Sandbox({ template: 'python' })
const sandbox = await provider.create({})

try {
  await sandbox.fs.write('/workspace/main.py', 'print("hello")')
  const { stdout } = await sandbox.process.exec('python3 main.py')
  console.log(stdout) // hello

  // A long command: stream it rather than waiting on one response.
  const build = await sandbox.process.spawn('pip install -r requirements.txt')
  for await (const chunk of build.stdout) process.stdout.write(chunk)
  await build.wait()

  // Serve it, and get an HTTPS URL for the port.
  const server = await sandbox.process.spawn('python3 -m http.server 8000')
  const { url } = await sandbox.ports!.connect(8000)
  console.log(url)
  await server.kill()
} finally {
  await sandbox.destroy()
}
```

## Capabilities

Every capability is `true` except `writableStdin`. kosa8's exec API takes
`cmd`, `image`, `env`, `stream`, `background` and `timeout_s`, and nothing
else: there is no stdin channel to offer, so `stdin.write` throws
`UnsupportedCapabilityError` rather than dropping the bytes silently.

`killableProcesses` is `true` and **measured** against a real kosa8 sandbox,
not asserted. See
[Providers (Advanced)](https://tanstack.com/ai/latest/docs/sandbox/providers-advanced#killableprocesses-per-provider)
for the evidence.

Two shapes of kosa8 are worth knowing when you read the output:

- A background command's stdout and stderr are merged into one output file, so
  `spawn().stderr` yields nothing and everything arrives on `stdout`.
- kosa8 fixes a sandbox's environment at create, so `env.set` merges later
  variables into each command this handle runs, rather than into the sandbox.

## Options

| Option | Env var | Meaning |
| --- | --- | --- |
| `apiKey` | `KOSA8_API_KEY` | kosa8 Cloud API key. |
| `baseUrl` | `KOSA8_CLOUD_URL` | API endpoint override. |
| `template` | `KOSA8_TEMPLATE` | `base`, `node`, `python`, `universal`, … |
| `image` | — | Any OCI image, instead of a template. |
| `size` | — | `2x4`, `4x8`, … (vCPU x GiB). |
| `docker` | — | Run a Docker daemon inside the sandbox. |
| `workdir` | — | Defaults to `/workspace`. |
| `egress` | — | Host-enforced network policy. |
| `ttlS` | — | Delete the sandbox after this many seconds. |
| `sleepAfterS` | — | Sleep after this many idle seconds (4 h by default). |
| `region` | — | Region to create in, e.g. `us-ash1`. |
| `labels` | — | Labels recorded on the sandbox, which kosa8's audit log carries. |

## Documentation

- [Sandbox providers](https://tanstack.com/ai/latest/docs/sandbox/providers)
- [Providers (Advanced)](https://tanstack.com/ai/latest/docs/sandbox/providers-advanced#kosa8)
- [kosa8 docs](https://kosa8.com/docs/)
