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

# @tanstack/ai-a2ui

First-class A2UI adapter for TanStack AI (`genUI` on the server, `genUiSurfaces` / `useGenUi` on the client).

Speaks A2UI 1.0 (and v0.9) directly over `a2ui-surface` AG-UI activity events with full protocol fidelity — no intermediate format translation.

```ts
// server
import { chat, genUI } from '@tanstack/ai'
import { a2ui } from '@tanstack/ai-a2ui'

chat({ adapter, messages, middleware: [genUI({ adapter: a2ui() })] })

// client
import { useChat, useGenUi } from '@tanstack/ai-react'
import { a2ui } from '@tanstack/ai-a2ui'

const { messages } = useChat({ threadId, connection })
const surfaces = useGenUi({ adapter: a2ui(), messages })
```
