/** The `stepName` prefix of the AG-UI step that chat() wraps each model call in. */
const MODEL_CALL_STEP = 'model-call-'

/** The `stepName` of chat()'s nth model call in a run. */
export function modelCallStepName(n: number): string {
  return `${MODEL_CALL_STEP}${n}`
}

/**
 * Whether a step is one model call of chat(). Only that step ends a message
 * in StreamProcessor: AG-UI lets a step be any node of a framework, so a
 * server that sends a step per graph node must not split its answer.
 */
export function isModelCallStep(stepName: string): boolean {
  return stepName.startsWith(MODEL_CALL_STEP)
}
