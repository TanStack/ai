import { getComputerUseToolMetadata } from '@tanstack/ai/adapter-internals'
import { Environment } from '../client/enums'
import { getGeminiProviderToolKind } from './gemini-provider-tool'
import type { Tool } from '@tanstack/ai'

const actions = [
  'click',
  'double_click',
  'triple_click',
  'right_click',
  'middle_click',
  'mouse_down',
  'mouse_up',
  'move',
  'type',
  'drag_and_drop',
  'wait',
  'press_key',
  'key_down',
  'key_up',
  'hotkey',
  'take_screenshot',
  'scroll',
]
const browserActions = ['open_web_browser', 'go_back', 'go_forward', 'navigate']

/** Gemini names each action separately. Only the portable computer owns these calls. */
export function portableComputer(tools: ReadonlyArray<Tool> | undefined) {
  const tool = tools?.find((item) => getComputerUseToolMetadata(item))
  if (!tools || !tool) return
  const browser = getComputerUseToolMetadata(tool)?.environment === 'browser'
  const names = new Set(browser ? [...actions, ...browserActions] : actions)
  const navigate = tools.find(
    (item) => item.metadata?.['__kind'] === 'computer_navigate',
  )
  const excludedPredefinedFunctions: Array<string> = []
  if (browser && !navigate) {
    names.delete('navigate')
    excludedPredefinedFunctions.push('navigate')
  }
  for (const other of tools) {
    if (other === tool || other === navigate) continue
    if (
      getComputerUseToolMetadata(other) ||
      getGeminiProviderToolKind(other) === 'computer_use'
    )
      throw new Error('Gemini accepts only one computer tool.')
    if (names.has(other.name))
      throw new Error(
        `Gemini computer use reserves the tool name "${other.name}".`,
      )
  }
  return {
    tool,
    navigate,
    names,
    config: {
      environment: browser
        ? Environment.ENVIRONMENT_BROWSER
        : Environment.ENVIRONMENT_DESKTOP,
      ...(excludedPredefinedFunctions.length && {
        excludedPredefinedFunctions,
      }),
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Gemini refused the action. The stream closes the tool call with this error. */
export class GeminiComputerBlocked extends Error {
  constructor() {
    super('Gemini blocked this computer action. No action was taken.')
  }
}

const OPEN_DECISIONS = new Set(['allowed', 'regular'])

export function needsConfirmation(args: Record<string, unknown>) {
  const decision = args['safety_decision']
  return isRecord(decision) && decision['decision'] === 'require_confirmation'
}

/** Keep the original arguments for replay, including the model's safety decision. */
export function computerArgs(name: string | undefined, raw: string) {
  if (!name) return raw
  let args: unknown
  try {
    args = JSON.parse(raw)
  } catch {
    return raw
  }
  if (!isRecord(args)) throw new Error('Invalid Gemini computer arguments.')
  const action = { type: 'gemini', name, args }
  if (!('safety_decision' in args)) return JSON.stringify({ action })
  const decision = args['safety_decision']
  if (!isRecord(decision) || typeof decision['decision'] !== 'string')
    throw new Error('Unrecognized Gemini safety decision. No action was taken.')
  const kind = decision['decision']
  if (OPEN_DECISIONS.has(kind)) return JSON.stringify({ action })
  if (kind === 'blocked' || kind === 'block') throw new GeminiComputerBlocked()
  if (kind !== 'require_confirmation')
    throw new Error('Unrecognized Gemini safety decision. No action was taken.')
  const message =
    typeof decision['explanation'] === 'string'
      ? decision['explanation']
      : 'Approve this Gemini computer action.'
  return JSON.stringify({
    action,
    pending_safety_checks: [
      { id: 'gemini-confirmation', code: decision['decision'], message },
    ],
  })
}

export function computerReplay(input: unknown) {
  if (!isRecord(input)) return
  const action = input['action']
  if (!isRecord(action) || action['type'] !== 'gemini') return
  const { name, args } = action
  if (typeof name !== 'string' || !isRecord(args)) return
  return { name, args }
}
