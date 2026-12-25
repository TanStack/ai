---
title: Workflow listing
id: workflow-listing
order: 15
description: "Draft a product listing with an agent. The same run then waits for approval and a catalog event."
keywords:
  - tanstack ai
  - tutorial
  - workflow
  - agentStep
  - approval
  - tanstack start
  - openai
---

Call `agentStep` from a workflow handler. The draft stays in the run store through approval and a catalog event.

This tutorial uses React, TanStack Start, and OpenAI. The steps take about 15 minutes.

## 1. Create a Start app

```bash
npx @tanstack/cli@latest create
```

Select React. Then install the packages:

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai @tanstack/ai-openai @tanstack/ai-workflow @tanstack/workflow-core zod

<!-- ::end:tabs -->

Put the OpenAI key in `.env.local`:

```bash
OPENAI_API_KEY=sk-...
```

## Server and page

- **Server.** The server runs the agent and stores the workflow run.
- **Page.** The page sends three commands and shows the draft text.

## 2. Add the server route

Create `src/routes/api.chat.ts` next to `index.tsx`. Start maps that file name to `/api/chat`.

```typescript ignore
import { createFileRoute } from '@tanstack/react-router'
import { defineAgent, toServerSentEventsResponse } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { agentStep, toAIStream } from '@tanstack/ai-workflow'
import {
  createWorkflow,
  inMemoryRunStore,
  runWorkflow,
} from '@tanstack/workflow-core'
import { z } from 'zod'

const listing = z.object({ listing: z.string() })

const writer = defineAgent({
  name: 'listing-writer',
  description: 'Drafts a product listing',
  inputSchema: z.object({ product: z.string() }),
  outputSchema: listing,
  run: (ctx) =>
    ctx.chat({
      adapter: openaiText('gpt-6.3-astra'),
      messages: [
        {
          role: 'user',
          content: `Write a product listing for ${ctx.input.product}.`,
        },
      ],
      outputSchema: listing,
      stream: true,
    }),
})

const listingWorkflow = createWorkflow({
  id: 'publish-listing',
  input: z.object({ product: z.string() }),
}).handler(async (ctx) => {
  const draft = await agentStep(ctx, 'draft-listing', writer, ctx.input)
  const review = await ctx.approve({ title: 'Publish this listing?' })
  if (!review.approved) return { published: false }
  await ctx.waitForEvent('catalog.published')
  return { ...draft, published: true }
})

// ponytail: one process memory. Swap in a shared RunStore for more than one server.
const runStore = inMemoryRunStore()

const commandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), product: z.string().min(1) }),
  z.object({
    action: z.literal('decide'),
    runId: z.string(),
    approvalId: z.string(),
    approved: z.boolean(),
  }),
  z.object({ action: z.literal('published'), runId: z.string() }),
])

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!process.env.OPENAI_API_KEY) {
          return new Response('Set OPENAI_API_KEY in .env.local', {
            status: 500,
          })
        }
        const command = commandSchema.safeParse(
          await request.json().catch(() => null),
        )
        if (!command.success) {
          return new Response('Invalid command', { status: 400 })
        }

        const data = command.data
        const options = { workflow: listingWorkflow, runStore }
        const events =
          data.action === 'start'
            ? runWorkflow({ ...options, input: { product: data.product } })
            : data.action === 'decide'
              ? runWorkflow({
                  ...options,
                  runId: data.runId,
                  approval: {
                    approvalId: data.approvalId,
                    approved: data.approved,
                  },
                })
              : runWorkflow({
                  ...options,
                  runId: data.runId,
                  signalDelivery: {
                    signalId: 'catalog-notification',
                    name: 'catalog.published',
                    payload: null,
                  },
                })

        return toServerSentEventsResponse(toAIStream(events))
      },
    },
  },
})
```

The handler has three pauses:

- `agentStep` calls the writer and stores `{ listing }`.
- `ctx.approve` stops the run until the page sends a decision.
- `ctx.waitForEvent` stops the run until the page sends `catalog.published`.

Pass `messages` into `ctx.chat`. The model call uses those messages.

`inMemoryRunStore` keeps the run in this one process. A second server does not read that store.

If the person rejects the draft, the handler returns `{ published: false }`.

## 3. Add the page

Replace `src/routes/index.tsx` with this page. The page reads each server-sent event. `CUSTOM` events carry the approval request and the catalog pause. `useChat` does not render those events.

```tsx ignore
import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'

type Phase = 'idle' | 'draft' | 'approval' | 'signal' | 'done'

type StreamEvent = {
  type?: string
  runId?: string
  delta?: string
  name?: string
  value?: unknown
  result?: unknown
  message?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toStreamEvent(value: unknown): StreamEvent | undefined {
  if (!isRecord(value)) return
  return {
    type: typeof value.type === 'string' ? value.type : undefined,
    runId: typeof value.runId === 'string' ? value.runId : undefined,
    delta: typeof value.delta === 'string' ? value.delta : undefined,
    name: typeof value.name === 'string' ? value.name : undefined,
    value: value.value,
    result: value.result,
    message: typeof value.message === 'string' ? value.message : undefined,
  }
}

function approvalIdFrom(value: unknown) {
  if (!isRecord(value) || typeof value.approvalId !== 'string') return
  return value.approvalId
}

async function readSse(
  response: Response,
  onEvent: (event: StreamEvent) => void,
) {
  const body = response.body
  if (!body) throw new Error('Empty response')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const blocks = buffer.split('\n\n')
    buffer = blocks.pop() ?? ''
    for (const block of blocks) {
      const line = block.split('\n').find((item) => item.startsWith('data:'))
      if (!line) continue
      const parsed: unknown = JSON.parse(line.slice(line.indexOf(':') + 1))
      const event = toStreamEvent(parsed)
      if (event) onEvent(event)
    }
  }
}

function ListingPage() {
  const [product, setProduct] = useState('linen tote')
  const [phase, setPhase] = useState<Phase>('idle')
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [runId, setRunId] = useState('')
  const [approvalId, setApprovalId] = useState('')

  async function post(body: Record<string, unknown>) {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        setError(await response.text())
        return
      }
      await readSse(response, (event) => {
        if (event.type === 'RUN_STARTED' && event.runId) setRunId(event.runId)
        if (event.type === 'TEXT_MESSAGE_CONTENT' && event.delta) {
          setDraft((current) => current + event.delta)
        }
        if (event.type === 'RUN_ERROR' && event.message) setError(event.message)
        if (event.type === 'RUN_FINISHED') {
          setResult(JSON.stringify(event.result, null, 2))
          setPhase('done')
        }
        if (
          event.type === 'CUSTOM' &&
          event.name === 'workflow.approval.requested'
        ) {
          const id = approvalIdFrom(event.value)
          if (!id) return
          setApprovalId(id)
          setPhase('approval')
        }
        if (event.type === 'CUSTOM' && event.name === 'workflow.signal.awaited') {
          setPhase('signal')
        }
      })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 p-4 text-white">
      <h1 className="text-xl">Publish a listing</h1>
      <p className="text-sm text-gray-400">
        The draft is stored. Approval and the catalog event resume the same
        run.
      </p>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const name = product.trim()
          if (!name) return
          setDraft('')
          setResult('')
          setPhase('draft')
          void post({ action: 'start', product: name })
        }}
      >
        <input
          value={product}
          onChange={(event) => setProduct(event.target.value)}
          className="flex-1 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-sm"
          aria-label="Product"
        />
        <button
          type="submit"
          disabled={busy || product.trim().length === 0}
          className="rounded-lg bg-orange-500 px-4 py-2 text-sm disabled:opacity-50"
        >
          Draft
        </button>
      </form>
      {draft ? (
        <pre className="whitespace-pre-wrap rounded-lg bg-gray-800 p-3 text-sm">
          {draft}
        </pre>
      ) : null}
      {phase === 'approval' ? (
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            className="rounded-lg bg-orange-500 px-4 py-2 text-sm"
            onClick={() =>
              void post({ action: 'decide', runId, approvalId, approved: true })
            }
          >
            Approve
          </button>
          <button
            type="button"
            disabled={busy}
            className="rounded-lg bg-gray-700 px-4 py-2 text-sm"
            onClick={() =>
              void post({
                action: 'decide',
                runId,
                approvalId,
                approved: false,
              })
            }
          >
            Reject
          </button>
        </div>
      ) : null}
      {phase === 'signal' ? (
        <button
          type="button"
          disabled={busy}
          className="w-fit rounded-lg bg-orange-500 px-4 py-2 text-sm"
          onClick={() => void post({ action: 'published', runId })}
        >
          Catalog published
        </button>
      ) : null}
      {result ? (
        <pre className="whitespace-pre-wrap rounded-lg bg-gray-800 p-3 text-sm">
          {result}
        </pre>
      ) : null}
      {error ? <p className="text-sm text-red-400">{error}</p> : null}
    </div>
  )
}

export const Route = createFileRoute('/')({
  component: ListingPage,
})
```

The page sends three commands:

- `start` begins the run for a product name.
- `decide` sends the approval id and a yes or a no.
- `published` sends the catalog event for the same run id.

When the approval event arrives, the page shows Approve and Reject.

## 4. Run the app

1. Copy `.env.example` to `.env.local`.
2. Make sure that `OPENAI_API_KEY` has a value.
3. From the repo root, run `pnpm --filter workflow-listing dev`.
4. Open http://localhost:3100.
5. Click Draft. Then click Approve. Then click Catalog published.

The page shows the draft text while the model writes. After Catalog published, the result contains `"published": true` and the listing text. A second click on Catalog published does not call the model. The signal id `catalog-notification` is already in the store.

<!-- ::client-example library=ai framework=react slug=workflow-listing -->

You have a listing draft that stays stored through approval and a catalog event.

Read [Workflows](../advanced/workflow) for the same handler steps without this page.

The full example is on GitHub: [TanStack/ai `examples/react/workflow-listing`](https://github.com/TanStack/ai/tree/main/examples/react/workflow-listing).
