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

# @tanstack/ai-sandbox-smolmachines

Run a TanStack AI sandbox in a local Smol Machines microVM. The official
`smolmachines` SDK embeds the runtime. Local use requires a supported hypervisor
and works without a Docker daemon or a Smol Cloud account.

```ts
import { defineSandbox } from '@tanstack/ai-sandbox'
import { smolMachinesSandbox } from '@tanstack/ai-sandbox-smolmachines'

const sandbox = defineSandbox({
  id: 'dev',
  provider: smolMachinesSandbox({ image: 'node:22-bookworm-slim' }),
})
```

Pass `withSandbox(sandbox)` as chat middleware. For Smol Cloud, set
`SMOL_CLOUD_TOKEN` and pass `target: 'cloud'` to `smolMachinesSandbox()`.

See the [provider guide](https://tanstack.com/ai/latest/docs/sandbox/providers)
and [Smol Machines host requirements](https://smolmachines.com/docs/sdk/with-local).
