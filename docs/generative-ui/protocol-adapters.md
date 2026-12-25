---
title: UI protocol adapters
id: generative-ui-protocol-adapters
order: 4
description: "Plug a UI protocol such as A2UI into chat() with the genUI middleware, then render its surfaces with useGenUi. Every adapter gives the same surface shape, so your render code stays the same."
keywords:
  - tanstack ai
  - generative ui
  - genUI
  - useGenUi
  - genUiSurfaces
  - a2ui
  - standardUI
  - defineGenUIAdapter
  - GenUISurface
---

Add `genUI({ adapter })` to `chat()` on the server. Then call `useGenUi({ adapter, messages })` on the client. The model renders UI in the language of the adapter. You get back an array of surfaces, in one shape for every adapter.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai @tanstack/ai-react @tanstack/ai-a2ui @tanstack/ai-openai

<!-- ::end:tabs -->

## Server: add genUI to chat()

Put `genUI()` in the `middleware` array. It gives the model the render tool of the adapter and its instructions. It also runs one session for each request.

```ts
// src/routes/api.chat.ts
import {
  chat,
  chatParamsFromRequest,
  genUI,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { a2ui } from '@tanstack/ai-a2ui'

export async function POST(request: Request) {
  const params = await chatParamsFromRequest(request)
  const stream = chat({
    adapter: openaiText('gpt-6.1-terra'),
    messages: params.messages,
    threadId: params.threadId,
    runId: params.runId,
    middleware: [genUI({ adapter: a2ui() })],
  })
  return toServerSentEventsResponse(stream)
}
```

The model now has a `render_ui` tool. Each call sends the UI to the client as activity events.

## Client: read the surfaces

Give `useGenUi` the same adapter and the messages from `useChat`. It returns one surface for each UI the model made.

```tsx
import { fetchServerSentEvents, useChat, useGenUi } from '@tanstack/ai-react'
import { a2ui } from '@tanstack/ai-a2ui'

export function Chat({ threadId }: { threadId: string }) {
  const { messages } = useChat({
    threadId,
    connection: fetchServerSentEvents('/api/chat'),
  })
  const surfaces = useGenUi({ adapter: a2ui(), messages })

  return <p>{surfaces.length} surfaces</p>
}
```

Not on React? `genUiSurfaces({ adapter, messages })` from `@tanstack/ai-client` returns the same array.

### The surface shape

Each surface is a `GenUISurface<TDocument, TExtra>`. The fields are the same for every adapter:

| Field      | What it holds                                                      |
| ---------- | ------------------------------------------------------------------ |
| `id`       | The surface id.                                                    |
| `status`   | Where the surface is in its life. See the list below.              |
| `document` | The surface in the UI language of the adapter.                     |
| `issues`   | The problems found in the surface. Each has a `message`.           |
| `extra`    | Detail that only this adapter gives. `undefined` when it has none. |

The `status` tells you what you can read:

- `'streaming'`: the surface is still arriving. `document` can be partial or missing.
- `'ready'`: the surface is complete. `document` is always defined.
- `'error'`: something failed, and `issues` says why. `document` can still hold the last good state.
- `'cancelled'`: the producer stopped the surface.

## Render any adapter with one loop

Switch on `status` and show `issues`. This loop does not know which adapter made the surface:

```tsx
import type { GenUISurface } from '@tanstack/ai-react'

export function Surfaces({
  surfaces,
}: {
  surfaces: ReadonlyArray<GenUISurface<unknown, unknown>>
}) {
  return (
    <>
      {surfaces.map((surface) => (
        <section key={surface.id}>
          {surface.status === 'streaming' && <p>Building...</p>}
          {surface.status === 'cancelled' && <p>Stopped.</p>}
          {surface.document !== undefined && (
            <pre>{JSON.stringify(surface.document, null, 2)}</pre>
          )}
          {surface.issues.map((issue, i) => (
            <p key={i} role="alert">
              {issue.message}
            </p>
          ))}
        </section>
      ))}
    </>
  )
}
```

Replace the `<pre>` with the renderer for your UI language. When you change the adapter, this loop does not change.

## Pick an adapter

| Adapter        | Package                   | Use it when                                                      |
| -------------- | ------------------------- | ---------------------------------------------------------------- |
| `a2ui()`       | `@tanstack/ai-a2ui`       | The model and your renderer both speak A2UI.                     |
| `standardUI()` | `@tanstack/ai-standard-ui` | The producer and the renderer speak different UI languages.      |
| your own       | `@tanstack/ai`            | You have your own UI format. See [Write your own adapter](#write-your-own-adapter). |

### a2ui()

`a2ui()` speaks A2UI 1.0 over `a2ui-surface` activity events. For A2UI v0.9, use `a2ui({ version: 'v0.9' })`.

- `document`: the ordered A2UI messages that build the surface. Give them to an A2UI renderer.
- `extra`: the full `A2uiSurface`. It has the components, the data model, the calls, the responses, and a folded snapshot in `extra.document`.

This view gives `document` to the A2UI store of `@tanstack/ai-generative-ui` and renders the result:

```tsx
import { useMemo } from 'react'
import { A2uiSurfaceStore } from '@tanstack/ai-generative-ui'
import { GenerativeUIRenderer } from '@tanstack/ai-generative-ui/react'
import type { A2uiMessage } from '@tanstack/ai-a2ui'

export function A2uiView({
  id,
  document,
}: {
  id: string
  document: ReadonlyArray<A2uiMessage>
}) {
  const graph = useMemo(() => {
    const store = new A2uiSurfaceStore()
    store.applyContainer(document)
    return store.getGraph(id)
  }, [id, document])

  return graph ? <GenerativeUIRenderer graph={graph} /> : null
}
```

### standardUI()

`standardUI({ adapter })` wraps a Standard UI v1 library adapter, such as `a2ui` from `@standard_ui/a2ui`. It sends `standard-ui` activity events.

Pick it when you mix producers and renderers that speak different UI languages. The cost is one conversion through the Standard UI core format.

```ts
import { genUI } from '@tanstack/ai'
import { standardUI } from '@tanstack/ai-standard-ui'
import { a2ui } from '@standard_ui/a2ui'

const middleware = [genUI({ adapter: standardUI({ adapter: a2ui }) })]
```

Use the same `standardUI({ adapter: a2ui })` in `useGenUi` on the client.

- `document`: the surface in the language of the client adapter.
- `extra.surface`: the raw Standard UI `SurfaceState`.

To let a later turn edit a surface from an earlier turn, also give the adapter to `useChat` with `genUi`. The server then gets the earlier `standard-ui` activities.

```tsx
import { fetchServerSentEvents, useChat, useGenUi } from '@tanstack/ai-react'
import { standardUI } from '@tanstack/ai-standard-ui'
import { a2ui } from '@standard_ui/a2ui'

const adapter = standardUI({ adapter: a2ui })

export function Chat({ threadId }: { threadId: string }) {
  const { messages } = useChat({
    threadId,
    connection: fetchServerSentEvents('/api/chat'),
    genUi: [adapter],
  })
  const surfaces = useGenUi({ adapter, messages })

  return <p>{surfaces.length} surfaces</p>
}
```

Without `genUi`, activity messages stay in the browser, and each turn starts with no surfaces on the server.

## Write your own adapter

Use `defineGenUIAdapter` when you have your own UI format. This adapter renders a metric card:

```ts
import { defineActivityType, defineGenUIAdapter } from '@tanstack/ai'
import type { GenUISurface } from '@tanstack/ai'
import { z } from 'zod'

const Metric = z.object({
  surfaceId: z.string(),
  title: z.string(),
  value: z.string(),
})
type MetricDocument = z.infer<typeof Metric>

// The activity event that carries one card to the client.
const metricCard = defineActivityType({
  activityType: 'app.metric-card',
  contentSchema: Metric,
})

export const metricAdapter = defineGenUIAdapter<MetricDocument>({
  name: 'metric',
  server: {
    instructions: 'Call render_metric to show a metric card.',
    tool: {
      name: 'render_metric',
      description: 'Render a metric card.',
      inputSchema: Metric,
    },
    createSession() {
      return {
        execute(args, context) {
          const parsed = Metric.safeParse(args)
          if (!parsed.success) {
            return { ok: false, error: parsed.error.message }
          }
          const card = parsed.data
          context?.emitActivity?.(metricCard, card.surfaceId, card)
          return { ok: true, surfaceId: card.surfaceId }
        },
      }
    },
  },
  client: {
    extractSurfaces(messages) {
      const surfaces: Array<GenUISurface<MetricDocument>> = []
      for (const message of messages) {
        for (const part of message.parts) {
          if (!metricCard.is(part)) continue
          surfaces.push({
            id: part.content.surfaceId,
            status: 'ready',
            document: part.content,
            issues: [],
            extra: undefined,
          })
        }
      }
      return surfaces
    },
  },
})
```

The two halves have one job each:

- `server.createSession().execute`: runs when the model calls the tool. It checks the input and sends the activity with `context?.emitActivity?.()`.
- `client.extractSurfaces`: reads the activity parts from the messages. It must return the full surface shape for each surface. Set `extra: undefined` when the adapter has no extra detail.

Then use the adapter on both sides:

1. On the server, add `genUI({ adapter: metricAdapter })` to `middleware`.
2. On the client, call `useGenUi({ adapter: metricAdapter, messages })`.

`useGenUi` caches the surfaces by `key`, or by `name` when `key` is not set. If two setups of one adapter read surfaces in different ways, give each setup its own `key`.

To learn more about activity events, see [Activities](../chat/activities).

Your metric adapter now renders through the same loop as `a2ui()`. The [`examples/generative-ui`](https://github.com/TanStack/ai/tree/main/examples/generative-ui) app switches between `a2ui()` and `standardUI()` with one render path.
