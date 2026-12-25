---
title: Run an AI agent in a Workflow
id: workflow
description: Use a typed AI agent in a durable business process with approval and external events.
keywords:
  - tanstack ai
  - workflow
  - durability
  - agent
  - approval
---

Use `agentStep` to draft a product listing inside a TanStack Workflow. The workflow waits for review and a catalog webhook before it records the listing as published.

## 1. Install the integration

<!-- ::start:tabs variant="package-manager" mode="install" -->

vanilla: @tanstack/ai @tanstack/ai-openai @tanstack/ai-workflow @tanstack/workflow-core zod

<!-- ::end:tabs -->

## 2. Define the workflow

```ts
import { defineAgent } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { agentStep } from '@tanstack/ai-workflow'
import { createWorkflow } from '@tanstack/workflow-core'
import { z } from 'zod'

const writer = defineAgent({
  name: 'listing-writer',
  description: 'Drafts a product listing',
  inputSchema: z.object({ product: z.string() }),
  outputSchema: z.object({ listing: z.string() }),
  run: (ctx) =>
    ctx.chat({
      adapter: openaiText('gpt-6.1-sol'),
      messages: [{ role: 'user', content: `Describe ${ctx.input.product}.` }],
      outputSchema: z.object({ listing: z.string() }),
      stream: true,
    }),
})

export const listingWorkflow = createWorkflow({
  id: 'publish-listing',
  input: z.object({ product: z.string() }),
}).handler(async (ctx) => {
  const draft = await agentStep(ctx, 'draft-listing', writer, ctx.input)
  const review = await ctx.approve({ title: 'Publish this listing?' })
  if (!review.approved) return { published: false }

  // Your catalog service sends this event when the listing goes live.
  await ctx.waitForEvent('catalog.published')
  return { ...draft, published: true }
})
```

Start the workflow with your Workflow runtime. Send approval decisions and catalog events to that runtime using the workflow run ID.

When the workflow resumes, it reads the stored draft from the `draft-listing` checkpoint. Keep that step ID stable across replays.

## Watch a workflow invocation

Pass the event stream from `runWorkflow()` to `toAIStream()` to get AG-UI chunks. Use `toServerSentEventsResponse()` to send those chunks to a client.

Each agent execution has a distinct `subagentRunId`. The `metadata.tanstack` fields identify the Workflow run, step, and attempt. Use the attempt ID to keep partial output from a failed attempt separate from the next attempt.

A workflow approval appears as a `workflow.approval.requested` custom event. Submit the decision to Workflow. When Workflow starts a new invocation, the stream opens a new run lifecycle for that invocation.

## Choose the recovery owner

One `agentStep` checkpoints the final agent result. A worker that stops before the checkpoint can execute the whole agent again. Keep results JSON-serializable and use idempotent side effects.

Use [durable Harness sessions](../harness/durable-sessions) when a long-running agent needs to recover within its model and tool loop.

The same steps are a React app in [Workflow listing](../tutorials/workflow-listing).
