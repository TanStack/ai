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

# @tanstack/ai-mistral

Mistral adapter for TanStack AI.

## Installation

```bash
npm install @tanstack/ai-mistral
# or
pnpm add @tanstack/ai-mistral
# or
yarn add @tanstack/ai-mistral
```

## Setup

Get your API key from [Mistral Console](https://console.mistral.ai/) and set it as an environment variable:

```bash
export MISTRAL_API_KEY="..."
```

## Usage

### Text/Chat Adapter

```typescript
import { mistralText } from '@tanstack/ai-mistral'
import { chat } from '@tanstack/ai'

const adapter = mistralText('mistral-large-latest')

const result = await chat({
  adapter,
  threadId: 'thread-1',
  stream: false,
  messages: [
    { role: 'user', content: 'Explain quantum computing in simple terms' },
  ],
})

console.log(result.text)
```

### With Explicit API Key

```typescript
import { createMistralText } from '@tanstack/ai-mistral'

const adapter = createMistralText(
  'mistral-large-latest',
  process.env.MISTRAL_API_KEY!,
)
```

## Supported Models

### Chat Models

- `mistral-5-flash` - Reasoning model for agents and code (1M context, vision)
- `mistral-5-nano` - Small, low-cost reasoning model (1M context, vision)
- `mistral-large-latest` - Frontier flagship model (128k context)
- `mistral-medium-latest` - Balanced multimodal model (vision)
- `mistral-small-latest` - Fast, affordable multimodal model (vision)
- `ministral-8b-latest` - 8B edge model
- `ministral-3b-latest` - 3B edge model
- `codestral-latest` - Code-specialized model (256k context)
- `magistral-medium-latest` - Reasoning model
- `magistral-small-latest` - Small reasoning model

See [Mistral model comparison](https://docs.mistral.ai/getting-started/models/compare) for full details.

## Features

- ✅ Streaming chat completions
- ✅ Structured output (JSON Schema)
- ✅ Function/tool calling
- ✅ Reasoning (magistral-\_ models — streamed as `REASONING\__` events)
- ✅ Multimodal input (text + images): requires a vision-capable model (`mistral-5-flash`, `mistral-5-nano`, `mistral-medium-latest`, or `mistral-small-latest`)
- ❌ Embeddings (use [@mistralai/mistralai](https://github.com/mistralai/client-ts) directly)
- ❌ Image generation

## Tree-Shakeable Adapters

This package uses tree-shakeable adapters, so you only import what you need:

```typescript
import { mistralText } from '@tanstack/ai-mistral'
```

## License

MIT
