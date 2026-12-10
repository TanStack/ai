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

# @tanstack/ai-standard-ui

Optional Standard UI (`@standard_ui/*`) adapter for TanStack AI `genUI()` and `useGenUi()`.

Allows mixing any `StandardUIV1` producer on the server with any `StandardUIV1` renderer on the client over `standard-ui` AG-UI activity events.

```ts
// server
import { chat, genUI } from '@tanstack/ai'
import { standardUI } from '@tanstack/ai-standard-ui'
import { a2ui } from '@standard_ui/a2ui'

chat({
  adapter,
  messages,
  middleware: [genUI({ adapter: standardUI({ adapter: a2ui() }) })],
})

// client
import { useChat, useGenUi } from '@tanstack/ai-react'
import { standardUI } from '@tanstack/ai-standard-ui'
import { a2ui } from '@standard_ui/a2ui'

const { messages } = useChat({ threadId, connection })
const surfaces = useGenUi({
  adapter: standardUI({ adapter: a2ui() }),
  messages,
})
```
