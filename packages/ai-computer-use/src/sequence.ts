import { action } from './control-plan'
import { checkState, modelControlPlan } from './model-plan'
import type { ComputerControl, ControlPlan } from './control-plan'
import type { ControlPermissions, ControlPlanner } from './model-plan'

type Check = NonNullable<ControlPlan['verifyStep']>

/** One exact, host-approved action. A button needs an application-specific effect check. */
export type ControlStep = {
  name: string
  role?: string
} & (
  | { type: 'focus' }
  | { type: 'select'; selected: boolean }
  | {
      type: 'fill'
      text: string
      /** Expected current value. Defaults to empty. */
      from?: string
    }
  | { type: 'press' | 'confirm'; verify: Check }
  | { type: 'insert'; text: string; verify: Check }
)

/** The runner checks the order, arguments and effects. Extra checks can only narrow access. */
export interface StepPermissions {
  steps: ReadonlyArray<ControlStep>
  allow?: ControlPlan['allow']
  verify?: ControlPlan['verify']
  /** Called after the effect of a step has been checked. */
  onStep?: (step: Readonly<ControlStep>) => void | Promise<void>
}

export interface ControlSequence
  extends
    StepPermissions,
    Pick<ControlPlan, 'threadId' | 'signal' | 'maxActions'> {
  /** Omit to execute the approved steps locally, with no model call. */
  planner?: ControlPlanner & { task: string }
}

/** Each run owns its position, even when a host reuses a permissions object. */
export function sequencePlan({
  steps,
  planner,
  signal,
  threadId,
  maxActions,
  allow,
  verify,
  onStep,
}: ControlSequence): ControlPlan {
  if (!steps.length) throw new TypeError('Provide at least one control step.')
  const approved = steps.map((step) => Object.freeze({ ...step }))
  const requests = approved.map((step) => {
    if (
      (step.type === 'press' ||
        step.type === 'confirm' ||
        step.type === 'insert') &&
      typeof step.verify !== 'function'
    ) {
      throw new TypeError('This control step requires a verify function.')
    }
    return action.parse({
      type: step.type,
      name: step.name,
      ...('text' in step && { text: step.text }),
      ...('selected' in step && { selected: step.selected }),
    })
  })
  let index = 0
  // A field can change while a streaming planner is deciding whether to press Save.
  const fields = new Map<number, ComputerControl>()
  const unchanged = (controls: ReadonlyArray<ComputerControl>) => {
    for (const field of fields.values()) {
      const matches = controls.filter(
        (c) => c.id === field.id || c.name === field.name,
      )
      const current = matches[0]
      if (
        matches.length !== 1 ||
        !current ||
        current.id !== field.id ||
        current.name !== field.name ||
        current.role !== field.role ||
        current.value !== field.value ||
        current.selected !== field.selected
      )
        return false
    }
    return true
  }
  const checks: ControlPermissions = {
    include: (c) =>
      approved.some(
        (s) => s.name === c.name && (s.role === undefined || s.role === c.role),
      ),
    allow(step, target, controls) {
      const next = approved[index]
      if (
        !next ||
        next.name !== target.name ||
        next.type !== step.type ||
        (next.role !== undefined && next.role !== target.role) ||
        controls.filter((c) => c.name === next.name).length !== 1 ||
        !unchanged(controls)
      )
        return false
      if ('text' in next && (!('text' in step) || step.text !== next.text))
        return false
      if (next.type === 'fill' && target.value !== (next.from ?? ''))
        return false
      if (
        next.type === 'select' &&
        (step.type !== 'select' ||
          step.selected !== next.selected ||
          typeof target.selected !== 'boolean')
      )
        return false
      return allow ? allow(step, target, controls) : true
    },
    async verifyStep(step, before, after) {
      const next = approved[index]
      if (!next) return false
      const check =
        next.type === 'press' ||
        next.type === 'confirm' ||
        next.type === 'insert'
          ? next.verify
          : checkState
      if ((await check(step, before, after)) !== true) return false
      if (step.type === 'fill' || step.type === 'select') {
        const field = after.find((c) => c.id === step.id)
        if (!field) return false
        fields.set(step.id, { ...field })
      } else {
        // A verified press or insert may close the form or rewrite a field.
        for (const id of [...fields.keys()]) {
          const current = after.find((c) => c.id === id)
          if (current) fields.set(id, { ...current })
          else fields.delete(id)
        }
      }
      index++
      await onStep?.(next)
      return true
    },
    verify(controls, capture) {
      if (index !== approved.length || !unchanged(controls)) return false
      return verify ? verify(controls, capture) : true
    },
  }
  const options = {
    threadId,
    signal,
    maxActions:
      planner?.maxActions === undefined
        ? maxActions
        : Math.min(maxActions ?? planner.maxActions, planner.maxActions),
  }
  if (planner) return modelControlPlan({ ...planner, ...options, ...checks })
  return { ...options, ...checks, plan: () => requests }
}
