---
title: Action Resolver
id: computer-use-action-resolver
order: 5
description: "Answer routine computer-use turns with your own fast code, before the model is called. The model takes only the turns that need it."
keywords:
  - tanstack ai
  - computer use
  - actionResolver
  - createComputerUse
  - fast model
  - latency
---

Each step of a computer-use agent waits for the model, often for one or more seconds. That wait also comes before the simple steps: a wait for a page to load, or a click on the one button that matters.

An action resolver answers those routine turns with your own code. It looks at the latest screenshot and returns one action, or it gives the turn to the model.

This page adds a resolver to your [computer use](./computer-use) app. The resolver asks a small, fast model to pick from a short list of actions.

## 1. Write the resolver

The resolver gets the latest screenshot as PNG bytes. Return an action to run it. Return `undefined` to let the model take the turn:

```ts
// computer/resolver.ts
import { chat } from '@tanstack/ai'
import { anthropicText } from '@tanstack/ai-anthropic'
import { z } from 'zod'
import type { ActionResolver } from '@tanstack/ai-computer-use'

const ChoiceSchema = z.object({
  choice: z.enum(['click', 'wait', 'unsure']).meta({
    description:
      'click: one green Continue button shows. wait: the page is loading. unsure: anything else.',
  }),
  x: z.number().meta({ description: 'The x of the button center, in pixels' }),
  y: z.number().meta({ description: 'The y of the button center, in pixels' }),
})

/** Asks the small model for the next step on one screenshot. */
export function pickStep(frame: Uint8Array, threadId: string) {
  return chat({
    adapter: anthropicText('claude-haiku-5-5'),
    threadId: `${threadId}-resolver`,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', content: 'Pick the next step for this page.' },
          {
            type: 'image',
            source: {
              type: 'data',
              mimeType: 'image/png',
              value: Buffer.from(frame).toString('base64'),
            },
          },
        ],
      },
    ],
    outputSchema: ChoiceSchema,
  })
}

export const actionResolver: ActionResolver = async ({ frame, threadId }) => {
  // The first turn has no screenshot yet. Take one without a model call.
  if (!frame) return { type: 'screenshot' }
  const picked = await pickStep(frame, threadId)
  if (picked.choice === 'wait') return { type: 'wait' }
  if (picked.choice === 'click') {
    return { type: 'click', x: picked.x, y: picked.y }
  }
  return undefined
}
```

`unsure` gives the turn to the model. Keep the list of choices short. A small list is fast, and a wrong choice is easy to see.

## 2. Give it to the computer

Pass the resolver to `createComputerUse`. The rest of the route stays the same:

```ts
// app/api/chat/route.ts
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'
import { actionResolver } from '../../../computer/resolver'

const computerUse = createComputerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
  actionResolver,
})
```

Keep `anthropicText('claude-opus-5-5')`, or `openaiText('gpt-6.3-astra')`, as the adapter of `chat()`. That model takes every turn that the resolver gives back.

## 3. Try it

Send a task that needs a click on the Continue button. The click comes from the resolver, without a wait for the large model. Then the large model takes the next turn and checks the page.

To see which turns the resolver answered, read `RUN_FINISHED` in `onChunk`. A resolved turn has `metadata.tanstack.answeredBy` set to the middleware name. `createComputerUse` uses `'computer-use'`. The `computerUse()` plugin uses `'tanstack/computer-use'`.

## How it works

The resolver runs before each model call. These rules decide each turn:

- **`undefined`:** the model takes the turn.
- **An action that changes the page:** after any action except `screenshot` and `wait`, the model takes the next turn. It checks the result of the action.
- **Turns in a row:** after `maxResolvedTurns` resolved turns in a row (default 3), the model takes the next turn.
- **Errors:** a resolver that throws fails the run. An action that is not valid also fails the run.
- **Providers:** the resolver works with the OpenAI and Anthropic adapters. With another adapter, the first resolved turn throws an error.

A resolved turn reaches the model as an ordinary computer tool call in the history. The model sees the action and its screenshot, as if it had picked the action itself.

## Advanced

### Check the page again before a click

The page can change after the screenshot that the resolver read. Call `screenshot()` to get a fresh frame, and click only if it agrees:

```ts
// computer/checked-resolver.ts
import { pickStep } from './resolver'
import type { ActionResolver } from '@tanstack/ai-computer-use'

export const actionResolver: ActionResolver = async ({
  frame,
  screenshot,
  threadId,
}) => {
  if (!frame) return { type: 'screenshot' }
  const before = await pickStep(frame, threadId)
  if (before.choice !== 'click') return undefined
  const now = await pickStep(await screenshot(), threadId)
  const isSamePlace =
    now.choice === 'click' &&
    Math.abs(now.x - before.x) < 10 &&
    Math.abs(now.y - before.y) < 10
  return isSamePlace ? { type: 'click', x: now.x, y: now.y } : undefined
}
```

The check costs one more screenshot and one more call of the small model. Use it only before an action that changes the page.

### Actions you can return

| Action | Fields |
| --- | --- |
| `screenshot` | none |
| `wait` | none. Waits 2 seconds. |
| `click` | `x`, `y`, and `button` (`'left'` or `'right'`, default `'left'`) |
| `double_click`, `move` | `x`, `y` |
| `type` | `text` |
| `keypress` | `keys`, for example `['CTRL', 'S']` |
| `scroll` | `x`, `y`, `scrollX`, `scrollY` in pixels |
| `drag` | `path`, an array of `{ x, y }` points |

Anthropic has two limits:

- A `scroll` moves on one axis. Set one of `scrollX` and `scrollY` to `0`. The scroll moves in steps of 100 pixels.
- A `drag` has exactly 2 points.

### When it saves time

A resolved turn saves one model call. It costs the time of your resolver. The resolver saves time when it answers faster than the model call that it replaces.

Each turn that the resolver gives back costs the resolver time too. Return `undefined` fast when the page is not one that your resolver knows.

To answer model calls in other kinds of agents, use the [`onBeforeModelCall` middleware hook](../advanced/middleware-advanced#onbeforemodelcall). The action resolver is built on it.
