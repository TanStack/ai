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

# @tanstack/ai-neon

Neon AI Gateway adapter for TanStack AI. One Neon credential reaches Claude, GPT, Gemini, and open models.

## Installation

```bash
npm install @tanstack/ai-neon
```

## Auth

Set `NEON_AI_GATEWAY_TOKEN` and `NEON_AI_GATEWAY_BASE_URL`. `neon env pull` writes both.

```bash
NEON_AI_GATEWAY_TOKEN=nt_live_...
NEON_AI_GATEWAY_BASE_URL=https://<branch>-api.ai.<cell>.<region>.aws.neon.tech
```

You can also pass the token and `baseURL` to a `create*` factory.

## Usage

```typescript
import { chat } from '@tanstack/ai'
import { neonText } from '@tanstack/ai-neon'

const stream = chat({
  adapter: neonText('claude-fable-5-2'),
  messages: [{ role: 'user', content: 'Hello' }],
  threadId: 'thread-1',
})
```

`neonText` sends models in `NEON_ANTHROPIC_MODELS` to the Anthropic Messages endpoint, `gpt-5-3-codex` and `gpt-5-5-pro` to the Responses endpoint, and every other chat model to Chat Completions. Pass `{ api: 'responses' }` to use Responses for another GPT model.

Use `neonImage` with `generateImage()` for Gemini images. Use `neonDecider` with `decide()` for Jev and OpenJev. See the [Neon adapter guide](../../docs/adapters/neon.md) for examples.
