import { tanstackMetadata } from './merge-metadata'
import type { ToolCallEndEvent } from '../types'
import type { AdapterYieldChunk } from './adapter-yield-chunk'

type JsonNode = {
  start: number
  end: number
  value: unknown
  keyToken?: string
  properties?: Map<string, JsonNode>
  items?: Array<JsonNode>
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right))
    return (
      left.length === right.length &&
      left.every((value, index) => sameJsonValue(value, right[index]))
    )
  if (
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    Array.isArray(left) ||
    Array.isArray(right)
  )
    return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        sameJsonValue(Reflect.get(left, key), Reflect.get(right, key)),
    )
  )
}

function scanJson(raw: string, parsed: unknown): JsonNode {
  let cursor = 0
  const whitespace = () => {
    while (
      raw[cursor] === ' ' ||
      raw[cursor] === '\t' ||
      raw[cursor] === '\r' ||
      raw[cursor] === '\n'
    )
      cursor++
  }
  const stringToken = () => {
    const start = cursor++
    while (cursor < raw.length) {
      if (raw[cursor] === '\\') cursor += 2
      else if (raw[cursor++] === '"') break
    }
    return raw.slice(start, cursor)
  }
  const value = (parsedValue: unknown): JsonNode => {
    whitespace()
    const start = cursor
    if (raw[cursor] === '{') {
      cursor++
      whitespace()
      const properties = new Map<string, JsonNode>()
      while (raw[cursor] !== '}') {
        const keyToken = stringToken()
        const key: unknown = JSON.parse(keyToken)
        whitespace()
        cursor++
        const child =
          parsedValue !== null &&
          typeof parsedValue === 'object' &&
          typeof key === 'string'
            ? Reflect.get(parsedValue, key)
            : undefined
        const childNode = value(child)
        if (typeof key === 'string')
          properties.set(key, { ...childNode, keyToken })
        whitespace()
        if (raw[cursor] !== ',') break
        cursor++
        whitespace()
      }
      cursor++
      return { start, end: cursor, value: parsedValue, properties }
    }
    if (raw[cursor] === '[') {
      cursor++
      whitespace()
      const items: Array<JsonNode> = []
      while (raw[cursor] !== ']') {
        items.push(
          value(
            Array.isArray(parsedValue) ? parsedValue[items.length] : undefined,
          ),
        )
        whitespace()
        if (raw[cursor] !== ',') break
        cursor++
      }
      cursor++
      return { start, end: cursor, value: parsedValue, items }
    }
    if (raw[cursor] === '"') stringToken()
    else
      while (cursor < raw.length && !/[\s,}\]]/.test(raw[cursor] ?? ''))
        cursor++
    return { start, end: cursor, value: parsedValue }
  }
  return value(parsed)
}

function serializeValue(
  value: unknown,
  raw: string,
  node: JsonNode | undefined,
  seen: Set<object>,
): { text: string | undefined; same: boolean } {
  if (typeof value === 'number') {
    if (node && Object.is(node.value, value)) {
      return { text: raw.slice(node.start, node.end), same: true }
    }
    if (Object.is(value, -0)) return { text: '-0', same: false }
    if (value === Infinity) return { text: '1e999', same: false }
    if (value === -Infinity) return { text: '-1e999', same: false }
    return { text: JSON.stringify(value), same: false }
  }
  if (value === null || typeof value !== 'object') {
    if (node && Object.is(node.value, value)) {
      return { text: raw.slice(node.start, node.end), same: true }
    }
    return { text: JSON.stringify(value), same: false }
  }
  if (seen.has(value))
    throw new TypeError('Cannot serialize circular tool input')
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const nodeItems =
        node && Array.isArray(node.value) ? node.items : undefined
      let allSame = nodeItems !== undefined && nodeItems.length === value.length
      const parts: Array<string> = new Array(value.length)
      for (let i = 0; i < value.length; i++) {
        const res = serializeValue(
          value[i],
          raw,
          nodeItems ? nodeItems[i] : undefined,
          seen,
        )
        if (!res.same) allSame = false
        parts[i] = res.text ?? 'null'
      }
      if (allSame && node) {
        return { text: raw.slice(node.start, node.end), same: true }
      }
      return { text: '[' + parts.join(',') + ']', same: false }
    }

    const nodeProps =
      node &&
      node.value !== null &&
      typeof node.value === 'object' &&
      !Array.isArray(node.value)
        ? node.properties
        : undefined
    const keys = Object.keys(value)
    let allSame = nodeProps !== undefined
    let definedCount = 0
    const properties: Array<string> = []
    for (const key of keys) {
      const propNode = nodeProps?.get(key)
      if (!propNode) allSame = false
      const res = serializeValue(Reflect.get(value, key), raw, propNode, seen)
      if (!res.same) allSame = false
      if (res.text !== undefined) {
        definedCount++
        properties.push(
          (propNode?.keyToken ?? JSON.stringify(key)) + ':' + res.text,
        )
      }
    }
    if (allSame && node && nodeProps && definedCount === nodeProps.size) {
      return { text: raw.slice(node.start, node.end), same: true }
    }
    return { text: '{' + properties.join(',') + '}', same: false }
  } finally {
    seen.delete(value)
  }
}

const UNPARSED = Symbol('unparsed')

function reconcileInternal(
  raw: string | undefined,
  input: unknown,
  preParsed: unknown,
): { args: string; strictValid: boolean; strictValue: unknown } {
  if (input === undefined) {
    const args = raw ?? ''
    if (preParsed !== UNPARSED) {
      return { args, strictValid: true, strictValue: preParsed }
    }
    try {
      return { args, strictValid: true, strictValue: JSON.parse(args) }
    } catch {
      return { args, strictValid: false, strictValue: undefined }
    }
  }
  if (raw === undefined) {
    const args = serializeValue(input, '', undefined, new Set()).text ?? ''
    try {
      return { args, strictValid: true, strictValue: JSON.parse(args) }
    } catch {
      return { args, strictValid: false, strictValue: undefined }
    }
  }
  let parsed: unknown = preParsed
  if (parsed === UNPARSED) {
    try {
      parsed = JSON.parse(raw)
    } catch {
      // Empty raw arguments are no arguments: the input is the value to keep.
      if (raw.trim() === '') {
        const args = serializeValue(input, '', undefined, new Set()).text ?? raw
        try {
          return { args, strictValid: true, strictValue: JSON.parse(args) }
        } catch {
          return { args, strictValid: false, strictValue: undefined }
        }
      }
      return { args: raw, strictValid: false, strictValue: undefined }
    }
  }
  if (sameJsonValue(parsed, input)) {
    return { args: raw, strictValid: true, strictValue: parsed }
  }
  const args =
    serializeValue(input, raw, scanJson(raw, parsed), new Set()).text ?? raw
  try {
    return { args, strictValid: true, strictValue: JSON.parse(args) }
  } catch {
    return { args, strictValid: false, strictValue: undefined }
  }
}

/**
 * Keep `raw` when it is the same JSON value as `input`. When they differ,
 * write `input` again and keep the raw tokens of the values that did not
 * change. Empty or missing raw arguments use the input.
 */
export function reconcileToolCallArguments(
  raw: string | undefined,
  input: unknown,
): string {
  return reconcileInternal(raw, input, UNPARSED).args
}

/**
 * The input of a tool call from its raw arguments: `{}` for an empty string,
 * `undefined` when the arguments are not complete JSON (for example cut off)
 * or are `null`.
 */
export function parseToolArguments(args: string): unknown {
  if (args.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(args)
    return parsed ?? undefined
  } catch {
    return undefined
  }
}

/**
 * The final arguments and input of a tool call at TOOL_CALL_END. `streamed`
 * is the text of its TOOL_CALL_ARGS deltas. The END's raw `args` (the
 * provider's own string) win over it, and stay as they are when they are the
 * same JSON value as the END's `input`. Malformed arguments also stay, so the
 * tool reports the error and the model can repair them. `input` is always
 * the parse of `args`.
 */
export function finishToolCallArguments(
  streamed: string,
  end: ToolCallEndEvent,
): { args: string; input: unknown } {
  const { args, input } = finishToolCallArgumentsDetailed(streamed, end)
  return { args, input }
}

export function finishToolCallArgumentsDetailed(
  streamed: string,
  end: ToolCallEndEvent,
): {
  args: string
  input: unknown
  strictValid: boolean
  strictValue: unknown
} {
  const metadata = tanstackMetadata(end)
  // Wire data: only a string is raw arguments.
  const endArgs: unknown = (end as AdapterYieldChunk).args ?? metadata?.args
  const rawArgs = typeof endArgs === 'string' ? endArgs : undefined
  const endInput = end.input ?? metadata?.input
  // Only an object or array is tool input. Anything else (`null`, a
  // function) keeps the raw or streamed arguments.
  const input =
    endInput !== null && typeof endInput === 'object' ? endInput : undefined
  let raw: string | undefined = rawArgs ?? streamed
  let preParsed: unknown = UNPARSED
  // Streamed text that is not JSON gives way to the input.
  if (rawArgs === undefined && input !== undefined) {
    try {
      preParsed = JSON.parse(raw)
    } catch {
      raw = undefined
    }
  }
  try {
    const res = reconcileInternal(raw, input, preParsed)
    const parsedInput =
      res.args.trim() === ''
        ? {}
        : res.strictValid
          ? (res.strictValue ?? undefined)
          : undefined
    return {
      args: res.args,
      input: parsedInput,
      strictValid: res.strictValid,
      strictValue: res.strictValue,
    }
  } catch {
    // An input with no JSON form (a cycle, a bigint): keep the raw arguments.
    const args = raw ?? streamed
    let strictValid = false
    let strictValue: unknown
    try {
      strictValue = JSON.parse(args)
      strictValid = true
    } catch {
      strictValue = undefined
    }
    return {
      args,
      input:
        args.trim() === ''
          ? {}
          : strictValid
            ? (strictValue ?? undefined)
            : undefined,
      strictValid,
      strictValue,
    }
  }
}
