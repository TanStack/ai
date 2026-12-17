import { chat } from '@tanstack/ai'
import { streamControlPlan } from './control-plan'
import type { AnyTextAdapter } from '@tanstack/ai'
import type { ComputerControl, ControlPlan } from './control-plan'

export interface ControlPlanner {
  /** Read one complete future action while checking the current action. */
  predictive?: boolean
  adapter: AnyTextAdapter
  reasoning?: 'low' | 'off'
  /** At most one further attempt with fresh controls. */
  fallbackAdapter?: AnyTextAdapter
  fallbackReasoning?: 'low' | 'off'
  maxActions?: number
  /** Called once before each request to a planner, including a fallback. */
  onPlan?: (attempt: 'primary' | 'fallback') => void
}

export interface ControlPermissions extends Pick<
  ControlPlan,
  'allow' | 'verify' | 'verifyStep' | 'allowResume'
> {
  /** Only share the names, roles and actions of these controls. */
  include: (control: ComputerControl) => boolean
}

/** Only effects visible in the next observation have a default check. */
export const checkState: NonNullable<ControlPlan['verifyStep']> = (
  step,
  before,
  after,
) => {
  const original = before.find((c) => c.id === step.id)
  const matches = after.filter((c) => c.id === step.id)
  const target = matches[0]
  if (
    !original ||
    !target ||
    matches.length !== 1 ||
    original.role !== target.role ||
    original.name !== target.name
  )
    return false
  switch (step.type) {
    case 'focus':
      return target.focused
    case 'select':
      return target.selected === step.selected
    case 'fill':
      return target.value === step.text
    case 'press':
    case 'insert':
    case 'confirm':
      return false
  }
}

export type ModelControlPlanOptions = ControlPlanner &
  ControlPermissions &
  Pick<ControlPlan, 'threadId' | 'signal'> & { task: string }

/** Ask a text adapter for a bounded plan. Only the host can authorize or verify effects. */
export function modelControlPlan({
  task,
  adapter,
  fallbackAdapter,
  reasoning,
  fallbackReasoning,
  onPlan,
  predictive,
  include,
  allow,
  verifyStep,
  ...options
}: ModelControlPlanOptions): ControlPlan {
  if (
    typeof include !== 'function' ||
    typeof allow !== 'function' ||
    typeof options.verify !== 'function'
  )
    throw new TypeError(
      'A model plan requires include, allow and verify functions.',
    )

  function planner(
    attempt: 'primary' | 'fallback',
    model: AnyTextAdapter,
    effort?: 'low' | 'off',
  ): NonNullable<ControlPlan['fallback']> {
    return (controls, completed, signal) => {
      const visible = controls
        .filter((c) => include(c) === true)
        .map(({ value, ...control }) => control)
      if (!visible.length) return []
      const history = completed.map(({ type, id }) => ({
        type,
        id,
        name: visible.find((c) => c.id === id)?.name,
      }))
      const goal = history.length
        ? task +
          '\nOnly finish the remaining steps. Already performed (do not repeat): ' +
          JSON.stringify(history)
        : task
      const stream = streamControlPlan(
        goal,
        async function* (prompt, planningSignal) {
          signal?.throwIfAborted()
          const abortController = new AbortController()
          const abort = () => abortController.abort(planningSignal?.reason)
          planningSignal?.throwIfAborted()
          planningSignal?.addEventListener('abort', abort, { once: true })
          try {
            onPlan?.(attempt)
            yield* chat({
              adapter: model,
              abortController,
              threadId: options.threadId ?? 'control-plan',
              reasoning: effort,
              messages: [{ role: 'user', content: prompt }],
            })
          } finally {
            planningSignal?.removeEventListener('abort', abort)
            abortController.abort()
          }
        },
      )
      return predictive
        ? predictNext(stream, visible, signal)
        : stream(visible, signal)
    }
  }

  const first = planner('primary', adapter, reasoning)
  return {
    ...options,
    plan: (controls, signal) => first(controls, [], signal),
    fallback:
      fallbackAdapter &&
      planner('fallback', fallbackAdapter, fallbackReasoning),
    allow: (step, target, controls) => {
      if (include(target) !== true) return false
      if (
        !verifyStep &&
        step.type !== 'focus' &&
        step.type !== 'select' &&
        !(step.type === 'fill' && target.value !== undefined)
      )
        return false
      return allow(step, target, controls)
    },
    verifyStep: verifyStep ?? checkState,
  }
}

// Only the runner can authorize an action. A prediction never touches the UI.
async function* predictNext(
  plan: ControlPlan['plan'],
  controls: ReadonlyArray<ComputerControl>,
  signal?: AbortSignal,
) {
  const controller = new AbortController()
  const abort = () => controller.abort(signal?.reason)
  signal?.throwIfAborted()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const steps = await plan(controls, controller.signal)
    if (!(Symbol.asyncIterator in steps)) {
      yield* steps
      return
    }
    const iterator = steps[Symbol.asyncIterator]()
    try {
      const read = () =>
        iterator.next().catch(() => ({ done: false as const, value: null }))
      let next = await read()
      while (!next.done) {
        if (next.value === null) {
          yield null
          return
        }
        const prediction = read()
        yield next.value
        next = await prediction
      }
    } finally {
      controller.abort()
      await iterator.return?.()
    }
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}
