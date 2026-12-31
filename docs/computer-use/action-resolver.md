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

Use `actionResolver` when you can pick the next click from a screenshot faster than the main model can. Return `undefined` when you need the main model to decide.

If you already know the actions, [run typed steps](#stream-a-plan-to-native-controls) with `computer.runPlan()`. A fixed sequence needs no model. You can also let a text model propose actions within the same limits.

## 1. Write the resolver

The resolver gets the latest screenshot as PNG bytes. Return an action to run it. Return `undefined` to let the model take the turn.

Install `@tanstack/ai-anthropic` and set `ANTHROPIC_API_KEY` on the server. This example uses Haiku to pick the next action.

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

Use a [computer-capable adapter](./computer-use#model-support) for the main `chat()` call. That model takes the turns the resolver gives back.

## 3. Try it

Send a task that needs a click on the Continue button. The click comes from the resolver, without a wait for the large model. Then the large model takes the next turn and checks the page.

To see which turns the resolver answered, read `RUN_FINISHED` in `onChunk`. A resolved turn has `metadata.tanstack.answeredBy` set to the middleware name. `createComputerUse` uses `'computer-use'`. The `computerUse()` plugin uses `'tanstack/computer-use'`.

## How it works

The resolver runs before each model call. These rules decide each turn:

- **`undefined`:** the model takes the turn.
- By default, the model checks the result after each action except `screenshot` and `wait`.
- **Turns in a row:** after `maxResolvedTurns` resolved turns in a row (default 3), the model takes the next turn.
- **Errors:** a resolver that throws fails the run. An action that is not valid also fails the run.
- The resolver supports OpenAI, Anthropic and [Gemini](../adapters/gemini#computer-use). With another adapter, the first resolved turn throws an error.

A resolved turn reaches the model as an ordinary computer tool call in the history. The model sees the action and its screenshot, as if it had picked the action itself.

## Advanced

### Draft from one command

Set `execution: { strategy: 'predictive', planner, fallback }` on `createComputerUse` to plan a task from the controls on the selected screen. Give it a trusted window. The planner receives control names, static text and whether each editable field is empty. After a verified step, a repair request includes the original window text, the current controls and each verified action with its arguments.

By default, the same setup can use screen tools. If the driver has no controls, or the planner asks for other tools before acting, the chat adapter gets a screenshot. It can request a batch of actions. The driver checks that the screenshot still matches before the batch and returns a fresh image after it. A change during the batch can still affect later actions. A denied or uncertain edit stops the plan.

**To limit access**, supply `execution.allow`. This exposes only `computer_plan` and disables the switch to screen tools. This example accepts two text adapters. It lets the model fill only a blank **Subject** field. The host checks the requested action before the driver touches the field.

```ts
import type { AnyTextAdapter } from '@tanstack/ai'
import { localComputer } from '@tanstack/ai-computer-local'
import { createComputerUse } from '@tanstack/ai-computer-use'

export async function draftSubject(planner: AnyTextAdapter, fallback: AnyTextAdapter) {
  const driver = localComputer()
  const computer = createComputerUse({
    driver,
    execution: {
      strategy: 'predictive',
      planner,
      fallback,
      allow: ([action, name]) => action === 'fill' && name === 'Subject',
    },
  })
  try {
    return await computer.run({
      task: 'Draft a Subject for the message on screen.',
      adapter: planner,
    })
  } finally {
    await computer.close()
  }
}
```

With `chat()`, register `computer.tools`, `computer.middleware` and `computer.interrupt` as usual. Use a dedicated chat for commands. The middleware turns the latest user text into a task and returns the local result. The planner can start work as soon as it emits the first complete action. In a harness, add `permissions()` before the `computerUse` plugin. The harness asks before the planner reads controls.

- **Default access.** The model can fill blank fields. It can switch to tabs and apps named in the command on macOS. Tab numbers start at 1. Keep the tabs in order. The driver checks the selected tab number. Verify the URL yourself.
- **Pickers.** The Mac helper can press Chromium list options when the picker label reports its value, such as “Change priority. High is selected”. After a tab switch or menu change, the planner waits for two matching observations. If a control disappears during a read, the Mac helper can read the same window again. It never repeats an uncertain click. Name the property in the command. Set `execution.self` to the exact option label for “me”. Without it, the planner skips that picker, finishes the other steps and names the skipped picker in its result.
- **Limits.** Your `allow` callback replaces the default action policy. Check every destination you permit. The runner checks up to 12 steps across both models. It has no submit action, but apps can save changes automatically. It stops when it cannot verify an edit. Check the result yourself.

### Stream a plan to native controls

Pass `steps` to `computer.runPlan()` when the user approves a known sequence. The runner checks the order, control names, arguments and results. You can use the same steps with [browser controls](./drivers#use-named-browser-controls) or [desktop controls](./drivers#choose-controls-for-macos-and-windows).

**Get approval in your app first.** A direct call runs outside chat approvals. Only use controls and text the user agreed to share.

Bring the editor to the front on macOS or Windows. This function turns on a checkbox named Wrap in that window. Omit `planner` to run it locally.

```ts
import { localComputer } from '@tanstack/ai-computer-local'
import { createComputerUse } from '@tanstack/ai-computer-use'
import type { ControlPlanner } from '@tanstack/ai-computer-use'

export async function enableWrap(planner?: ControlPlanner) {
  const computer = createComputerUse({
    driver: localComputer(),
  })
  try {
    return await computer.runPlan({
      steps: [{ type: 'select', name: 'Wrap', selected: true }],
      planner: planner && { ...planner, task: 'Turn on Wrap.' },
      maxActions: 1,
    })
  } finally {
    await computer.close()
  }
}
```

Each step needs a unique accessible name. Add `role` to require an exact role too. The runner reads the controls again before each action.

| Step | What the runner checks |
| --- | --- |
| `focus` | The same control gets focus. |
| `select` | The control has a boolean state and ends in the requested state. |
| `fill` | The field starts empty and ends with the requested text. Set `from` to replace a known value. Native fields need `readText`, which `localComputer()` turns on by default. |
| `press`, `confirm`, `insert` | Supply `verify(step, before, after)` on that step. Check the effect in the app, such as a saved draft. |

The runner checks earlier fills and selections before the next action and at the end. Use these steps for forms that keep their fields visible. If a save changes screens, [supply your own plan](#supply-your-own-plan) and check the destination.

- Add `allow` to restrict each action further. Add `verify` on the plan to check the final result.
- Use `onStep` to report progress after each successful check. Pass `signal` to stop a run.
- Set `maxActions` to limit the whole run. The default is eight. When you set two limits, the smaller one wins.

### Choose a planner

Pass a [streaming text adapter](../getting-started/overview#provider-adapters) as `planner.adapter`. The model must produce JSON as text. It needs no computer tool. The prompt includes the task and matching controls. It omits field values. Names and the task itself can contain private data.

- Use `fallbackAdapter` for one more attempt if the first model stops before acting. Set `reasoning` and `fallbackReasoning` only when your models support them.
- Use `onPlan` to count `primary` and `fallback` requests. A failed check stops the sequence. The runner never retries a write on its own.
- The model can group up to eight actions. The runner validates the group first and checks each action separately. A failed check skips the rest.

A streaming model planner reads one more action while the current action runs. The runner checks the new action against fresh controls and your permissions before it runs. If the previous check fails, the runner discards the prediction. This option applies to streamed control plans. It never predicts clicks from a screenshot.

For tasks where the order depends on the result, pass `modelControlPlan({ task, adapter, include, allow, verify })` to `runPlan`. Limit the controls with `include`. Check each action with `allow`. Use `verifyStep` for effects the runner cannot see, such as a button saving a file.

After any action, this lower-level API needs `allowResume(controls, completed)` before it can ask the fallback model. Only permit a retry if you can rule out duplicate changes.

A call to `observe()` on the same native session during approval invalidates that observation. The runner stops with `changed`.

### Check a Windows control

Match the exact role and accessible name in the current observation. Require one match. Use only actions in its `actions` list. IDs belong to one session.

- For a `Button` or `Hyperlink`, use `press`. Check the expected change in the app.
- For a `CheckBox`, use `select` with `selected: true` or `selected: false`. Check `selected` on the same ID.
- For a `RadioButton`, use `select` with `selected: true`. Check `selected` on the same ID. To clear that choice, select another button in the group.
- For an `Edit` field, use `focus` or `fill`. A fill replaces the field value. To check the value yourself, enable `readText` only for a trusted window.

A mixed checkbox has `selected: null` and offers no actions. If a toggle leaves the box in this state, `runPlan` stops with `changed`. Open a new session to check the result. The helper never toggles the box twice for one action.

Windows controls do not offer `insert` or `confirm`. If a check fails, stop. Do not repeat the write. The first attempt can change the app even when the check fails.

### Give chat a restricted task

Pass `planner` and `permissions` to `createComputerUse`. The chat model gets one tool, `computer_plan`. Your app decides which tasks it can request. The planner gets only the controls that match the approved steps.

Here the app has permission to turn on Wrap for one thread. The chat adapter must support tool calls. The planner can use a different text adapter.

```ts
import { chat } from '@tanstack/ai'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { openaiText } from '@tanstack/ai-openai'
import type { ComputerDriver, ControlPlanner } from '@tanstack/ai-computer-use'

export async function wrapWithChat(
  driver: ComputerDriver,
  planner: ControlPlanner,
  threadId: string,
) {
  const task = 'Turn on Wrap.'
  const computer = createComputerUse({
    driver,
    planner,
    permissions(request, context) {
      if (request !== task || context.threadId !== threadId) return
      return { steps: [{ type: 'select', name: 'Wrap', selected: true }] }
    },
  })
  try {
    return await chat({
      adapter: openaiText('gpt-6.3-astra'),
      threadId,
      messages: [{ role: 'user', content: task }],
      tools: computer.tools,
      middleware: [computer.middleware],
      interrupts: [computer.interrupt],
      stream: false,
    })
  } finally {
    await computer.close()
  }
}
```

Keep the user's approval in your app. Treat the task as model input. Return `undefined` to deny it before the planner sees any controls. Close the shared driver session when you finish using it.

For custom checks, return `include`, `allow` and `verify` from `permissions`. Add `verifyStep` for a button, a submission or text that the driver cannot read.

The tool returns `status` and `completed`. Only `verified` means the task passed the final check. To request approval through the harness, see [Give your agent a computer](../harness/computer-use#restrict-the-agent-to-approved-tasks).

### Supply your own plan

For full control, pass `plan(controls)`, `allow` and `verify` to `runPlan`. Return an array of actions from `plan`. Use an exact, unique name or a control ID. For example, `{ type: 'press', name: '8' }` presses the button labeled 8.

| Action | Effect |
| --- | --- |
| `press` | Press a button. |
| `select` | Set a checkbox or select a radio button. On Windows, you cannot clear a radio button directly. |
| `focus` | Move focus to a field. |
| `fill` or `insert` | Replace the field value or add text at the selection. |
| `confirm` | Submit a focused field that supports this action. |

For a custom model, use `streamControlPlan(task, stream)` as the planner. The `stream` function receives the prompt and an optional abort signal. It returns a chat stream. Filter the controls before you pass them to this planner. Its prompt can include field values.

If the prompt lists only button names, return quoted names such as `["8","Add"]`. For other prompts, quote digit labels in action arrays, as in `["press","8"]`. If the model omits the quotes, a unique digit label takes priority.

Use only numeric IDs from the prompt. `streamControlPlan` shows IDs for controls with missing or duplicate names. If the prompt omits ID 8, the planner rejects `{"type":"press","id":8}` even for a button labeled 8.

Read `status` and `completed` in the result.

- `verified` means that `verify` returned true.
- `unavailable` means that the driver found no controls.
- `denied` or `limit` means that the runner stopped before the next action.
- `changed` or `unverified` means that the result needs review. A failed action can still change the app.

Before you retry a submission, check the app for a saved result.

### Let the resolver take two actions

Set `maxResolvedActions: 2` on `createComputerUse` to let the resolver click Start and then select a button. Check the new screenshot before each click. Return `undefined` if you cannot identify the target.

Each action still runs as a separate tool call. The model takes over when either limit applies.

- `maxResolvedActions` counts actions other than `screenshot` and `wait`. It defaults to 1.
- `maxResolvedTurns` counts every turn the resolver answers. It defaults to 3.

For example, a screenshot, a click, another screenshot and a second click need four turns. Set `maxResolvedTurns: 4` for that sequence. If an action leaves no new screenshot, the model takes over.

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

With Gemini, keep each point inside the active screen. A `scroll` moves 1 to 999 pixels on one axis. A `drag` needs exactly two points.

The driver uses your exact pixels. The adapter converts them to Gemini's coordinate grid for the next model turn. A local action has no model signature, so the adapter sends Google's [placeholder for a call from your app](https://docs.cloud.google.com/gemini/platform/models/capabilities/thinking/thought-signatures). It keeps the original signature on calls from Gemini.

### When it saves time

A resolved turn saves one model call. It costs the time of your resolver. The resolver saves time when it answers faster than the model call that it replaces.

Each turn that the resolver gives back costs the resolver time too. Return `undefined` fast when the page is not one that your resolver knows.

To answer model calls in other kinds of agents, use the [`onBeforeModelCall` middleware hook](../advanced/middleware-advanced#onbeforemodelcall). The action resolver is built on it.
