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

## Surface shape

`useGenUi` returns the same surface shape for every adapter. You can change the adapter and keep your render loop.

Each surface has these fields:

- `id`: the surface id.
- `status`: `'streaming'`, `'ready'`, `'error'`, or `'cancelled'`.
- `document`: the surface in the adapter's UI language.
- `issues`: the problems found in the surface.
- `extra`: the detail that only this adapter gives.

For `a2ui()`, `document` is the ordered A2UI messages that build the surface. Give them to an A2UI renderer. `extra` is the full `A2uiSurface`, with `components`, `dataModel`, `calls`, `responses`, and a folded snapshot in `extra.document`.

A `'ready'` surface always has a `document`. An `'error'` surface lists the reason in `issues`, for example an ignored data update with an unsafe path.

```tsx
const surfaces = useGenUi({ adapter: a2ui(), messages })

return surfaces.map((surface) =>
  surface.status === 'error' ? (
    <p key={surface.id}>{surface.issues[0]?.message}</p>
  ) : (
    <pre key={surface.id}>{JSON.stringify(surface.document, null, 2)}</pre>
  ),
)
```
