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
// server: src/routes/api.chat.ts
import {
  chat,
  chatParamsFromRequest,
  genUI,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { standardUI } from '@tanstack/ai-standard-ui'
import { a2ui } from '@standard_ui/a2ui'

export async function POST(request: Request) {
  const params = await chatParamsFromRequest(request)
  const stream = chat({
    adapter: openaiText('gpt-6.1-terra'),
    messages: params.messages,
    threadId: params.threadId,
    runId: params.runId,
    middleware: [genUI({ adapter: standardUI({ adapter: a2ui }) })],
  })
  return toServerSentEventsResponse(stream)
}
```

Render the surfaces on the client. See [Surface shape](#surface-shape) for the fields.

```tsx
// client
import { fetchServerSentEvents, useChat, useGenUi } from '@tanstack/ai-react'
import { standardUI } from '@tanstack/ai-standard-ui'
import { a2ui } from '@standard_ui/a2ui'

const adapter = standardUI({ adapter: a2ui })

export function Surfaces({ threadId }: { threadId: string }) {
  const { messages } = useChat({
    threadId,
    connection: fetchServerSentEvents('/api/chat'),
    // Sends the earlier `standard-ui` activities to the server, so a later
    // turn can edit a surface from an earlier one.
    genUi: [adapter],
  })
  const surfaces = useGenUi({ adapter, messages })

  // Replace the `<pre>` with your renderer.
  return (
    <>
      {surfaces.map((surface) =>
        surface.status === 'error' ? (
          <p key={surface.id}>
            {surface.issues.map((issue) => issue.message).join(', ')}
          </p>
        ) : (
          <pre key={surface.id}>
            {JSON.stringify(surface.document, null, 2)}
          </pre>
        ),
      )}
    </>
  )
}
```

## Surface shape

`useGenUi` returns the same `GenUISurface` shape for every adapter. If you change the adapter, your render loop does not change.

- `id`: the surface id. For A2UI documents, this is the A2UI `surfaceId`.
- `status`: `'streaming'`, `'ready'`, `'error'`, or `'cancelled'`.
- `document`: the surface in the language of the client adapter. With no client adapter, it is the Standard UI core document. It can be partial while `status` is `'streaming'`. It is always defined when `status` is `'ready'`. If the conversion fails, `status` is `'error'` and `issues` says why.
- `issues`: the problems in the surface. Each issue has a `message`, and can have a `code` and a `severity`.
- `extra.surface`: the raw Standard UI `SurfaceState`.
