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
- By default, the model checks the result after each action except `screenshot` and `wait`.
- **Turns in a row:** after `maxResolvedTurns` resolved turns in a row (default 3), the model takes the next turn.
- **Errors:** a resolver that throws fails the run. An action that is not valid also fails the run.
- **Providers:** the resolver works with the OpenAI and Anthropic adapters. With another adapter, the first resolved turn throws an error.

A resolved turn reaches the model as an ordinary computer tool call in the history. The model sees the action and its screenshot, as if it had picked the action itself.

## Advanced

### Stream a plan to native controls

Pass `openaiControlPlan` to `computer.runPlan` to start with Luna. If Luna cannot finish, Terra can propose the remaining actions from a fresh list of controls.

**Limit access before you start.** Plans run outside the chat tool approval system. Your app must supply the checks. Control names can contain private information.

1. Install `@tanstack/ai-openai` with the [local driver](./drivers#your-own-computer).
2. Set `OPENAI_API_KEY` in the process that runs the driver.
3. Bring a window with one Wrap checkbox to the front.
4. On a [Mac](./drivers#read-controls-in-one-mac-window), call `enableWrap({ pid })`. On [Windows](./drivers#choose-one-window-on-windows), call `enableWrap({ pid, hwnd })`. For a Windows web page, include its exact `url`.

```ts
import {
  localComputer,
  macControls,
  windowsControls,
} from '@tanstack/ai-computer-local'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { openaiControlPlan } from '@tanstack/ai-computer-use/openai'
import type { ComputerControl } from '@tanstack/ai-computer-use'

export async function enableWrap(
  app: { pid: number } | { pid: number; hwnd: number; url?: string },
) {
  const controls = 'hwnd' in app ? windowsControls(app) : macControls(app)
  const role = 'hwnd' in app ? 'CheckBox' : 'AXCheckBox'
  const computer = createComputerUse({ driver: localComputer({ controls }) })
  const wrap = (c: ComputerControl) => c.role === role && c.name === 'Wrap'
  try {
    return await computer.runPlan(
      openaiControlPlan({
        task: 'Turn on Wrap.',
        maxActions: 1,
        include: wrap,
        allow: (step, target, list) =>
          list.filter(wrap).length === 1 &&
          target.selected === false &&
          step.type === 'select' &&
          step.selected,
        verifyStep: (step, before, after) =>
          before.some((c) => c.id === step.id && c.selected === false) &&
          after.some((c) => c.id === step.id && wrap(c) && c.selected === true),
        verify: (list) => {
          const matches = list.filter(wrap)
          return matches.length === 1 && matches[0]?.selected === true
        },
      }),
    )
  } finally {
    controls.close()
    await computer.close()
  }
}
```

The runner shares the queue with computer tool calls. Each complete action can run while the model writes the next one.

The model can predict up to eight actions in one group. For example, it can send three digit buttons and Delete together. If the next step depends on a result, the model can stop for a fresh observation.

The runner checks the format of the whole group first. Each action counts toward `maxActions`. If a check fails, the runner skips the rest of the group.

- `include` limits which controls the models see and use. The helper omits field values from both prompts.
- The runner reads the controls again before it calls `allow` for each action. On Windows and Mac, approval applies only to that observation. If you call `observe()` on the same session during approval, the runner stops with `changed`.
- `verifyStep` checks the controls before and after each action. For a button, check the effect of the press.
- `verify` checks the final state. Its second argument can request a screenshot of the whole main display.

If Luna stops or the final check fails, the runner can ask Terra once. Both models share `maxActions`, which defaults to eight. A denial, a target change or a failed step check stops the run.

After any action, the runner needs your permission to continue with Terra. Only supply `allowResume(controls, completed)` for tasks that you can safely resume. Check the fresh controls against the completed actions. In `allow`, reject any action that can duplicate a previous change.

### Check a Windows control

Match the exact role and accessible name in the current observation. Require one match. Use only actions in its `actions` list. IDs belong to one session.

- For a `Button` or `Hyperlink`, use `press`. Check the expected change in the app.
- For a `CheckBox`, use `select` with `selected: true` or `selected: false`. Check `selected` on the same ID.
- For a `RadioButton`, use `select` with `selected: true`. Check `selected` on the same ID. To clear that choice, select another button in the group.
- For an `Edit` field, use `focus` or `fill`. A fill replaces the field value. To check the value yourself, enable `readText` only for a trusted window.

A mixed checkbox has `selected: null` and offers no actions. If a toggle leaves the box in this state, `runPlan` stops with `changed`. Open a new session to check the result. The helper never toggles the box twice for one action.

Windows controls do not offer `insert` or `confirm`. If a check fails, stop. Do not repeat the write. The first attempt can change the app even when the check fails.

### Give chat a restricted task

Pass `planner` and `permissions` to `createComputerUse`. The model gets one tool, `computer_plan`. It can request a task. Your app decides which actions to allow.

In this example, the host allows one task on one checkbox. The chat model can ask for the task. The quick model chooses an action. If the quick model stops before acting, the second model gets one attempt.

```ts
import { chat } from '@tanstack/ai'
import { localComputer, macControls } from '@tanstack/ai-computer-local'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { openaiText } from '@tanstack/ai-openai'

export async function wrapWithChat(pid: number) {
  const controls = macControls({ pid })
  const task = 'Turn on Wrap.'
  const computer = createComputerUse({
    driver: localComputer({ controls }),
    planner: {
      adapter: openaiText('gpt-6-luna'),
      reasoning: 'off',
      fallbackAdapter: openaiText('gpt-6.3-astra'),
      fallbackReasoning: 'low',
      maxActions: 1,
    },
    permissions: (request: string) => {
      if (request !== task) return
      return {
        include: (c) => c.role === 'AXCheckBox' && c.name === 'Wrap',
        allow: (step, target, list) =>
          list.filter((c) => c.name === 'Wrap').length === 1 &&
          target.selected === false &&
          step.type === 'select' &&
          step.selected,
        verify: (list) => {
          const matches = list.filter((c) => c.name === 'Wrap')
          return matches.length === 1 &&
            matches[0]?.role === 'AXCheckBox' && matches[0].selected === true
        },
      }
    },
  })
  try {
    return await chat({
      adapter: openaiText('gpt-6.3-astra'),
      threadId: 'wrap',
      messages: [{ role: 'user', content: task }],
      tools: computer.tools,
      middleware: [computer.middleware],
      interrupts: [computer.interrupt],
      stream: false,
    })
  } finally {
    await computer.close()
    controls.close()
  }
}
```

- `permissions(task, context)` gets the requested task, thread ID and abort signal. Return `undefined` to deny the task before the planner sees any controls.
- Keep the user's approval in your app. Treat the task string as model input. Check the target and arguments in `allow`.
- By default, the runner checks focus, selection and visible field values. For `press`, `confirm` or `insert`, provide `verifyStep`. A `fill` also needs this check unless the field value is visible.
- For a direct call with your own text adapters, pass `modelControlPlan` to `computer.runPlan`. Supply the planner options, your checks and the `task` in one object.

The tool returns `status` and `completed`. Only `verified` means the task passed your final check. To request approval through the harness, see [Give your agent a computer](../harness/computer-use#restrict-the-agent-to-approved-tasks).

### Supply your own plan

For a known sequence, return an array from `plan(controls)`. Use an exact, unique name or a control ID. For example, `{ type: 'press', name: '8' }` presses the button labeled 8.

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

### When it saves time

A resolved turn saves one model call. It costs the time of your resolver. The resolver saves time when it answers faster than the model call that it replaces.

Each turn that the resolver gives back costs the resolver time too. Return `undefined` fast when the page is not one that your resolver knows.

To answer model calls in other kinds of agents, use the [`onBeforeModelCall` middleware hook](../advanced/middleware-advanced#onbeforemodelcall). The action resolver is built on it.
