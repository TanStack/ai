/**
 * What the host and one executor process say to each other: one JSON document per line, on the executor's stdin
 * (host to executor) and stdout (executor to host).
 *
 * The executor runs generated code, so everything it sends is hostile input. `LineReader` limits how much the host
 * buffers from it, and `parseExecutorMessage` checks the shape of every message before the host acts on it.
 */
import type { ExecutionResult } from '@tanstack/ai-isolate'

/** Host to executor. */
export type HostMessage =
  | {
      type: 'run'
      code: string
      tools: Array<string>
      timeout: number
      memoryLimit: number
    }
  | { type: 'result'; id: number; ok: true; value: unknown }
  | { type: 'result'; id: number; ok: false; error: string }

/** Executor to host. */
export type ExecutorMessage =
  | { type: 'ready' }
  | { type: 'call'; id: number; name: string; args: unknown }
  | { type: 'done'; result: ExecutionResult }

/** The largest message the host reads from an executor. */
export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024
/** The most bytes the host reads from one executor in its lifetime. */
export const MAX_TOTAL_BYTES = 256 * 1024 * 1024
/** The most console output the host keeps from one execution, in characters. */
export const MAX_LOG_CHARS = 64 * 1024

const MAX_TEXT_CHARS = 64 * 1024
const MAX_NAME_CHARS = 256

/** The executor broke the protocol. The host kills it. */
export class ProtocolError extends Error {}

const NEWLINE = 0x0a

/**
 * Splits a byte stream into JSON messages without ever holding more than one unfinished message. Throws a
 * `ProtocolError` when the stream is too large, has too many messages, or carries a line that is not JSON.
 */
export class LineReader {
  private readonly parts: Array<Buffer> = []
  private partial = 0
  private total = 0
  private lines = 0

  constructor(
    private readonly onMessage: (message: unknown) => void,
    private readonly maxMessages: number,
  ) {}

  push(chunk: Buffer): void {
    this.total += chunk.length
    if (this.total > MAX_TOTAL_BYTES) {
      throw new ProtocolError(`more than ${MAX_TOTAL_BYTES} bytes`)
    }
    let start = 0
    for (let end = chunk.indexOf(NEWLINE); end !== -1;) {
      this.finishLine(chunk.subarray(start, end))
      start = end + 1
      end = chunk.indexOf(NEWLINE, start)
    }
    if (start < chunk.length) {
      this.parts.push(chunk.subarray(start))
      this.partial += chunk.length - start
      if (this.partial > MAX_MESSAGE_BYTES) {
        throw new ProtocolError(
          `a message is larger than ${MAX_MESSAGE_BYTES} bytes`,
        )
      }
    }
  }

  private finishLine(tail: Buffer): void {
    if (this.partial + tail.length > MAX_MESSAGE_BYTES) {
      throw new ProtocolError(
        `a message is larger than ${MAX_MESSAGE_BYTES} bytes`,
      )
    }
    if (++this.lines > this.maxMessages) {
      throw new ProtocolError(`more than ${this.maxMessages} messages`)
    }
    const line =
      this.parts.length === 0 ? tail : Buffer.concat([...this.parts, tail])
    this.parts.length = 0
    this.partial = 0
    let message: unknown
    try {
      message = JSON.parse(line.toString('utf8'))
    } catch {
      throw new ProtocolError('a message is not valid JSON')
    }
    this.onMessage(message)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const text = (value: unknown, fallback: string, max: number): string =>
  typeof value === 'string' ? value.slice(0, max) : fallback

/** The console output, capped, in the shape `ExecutionResult.logs` expects. */
function parseLogs(value: unknown): Array<string> {
  if (!Array.isArray(value)) return []
  const logs: Array<string> = []
  let budget = MAX_LOG_CHARS
  for (const line of value) {
    if (typeof line !== 'string') continue
    if (line.length > budget) {
      logs.push(`${line.slice(0, budget)} [truncated]`)
      break
    }
    budget -= line.length
    logs.push(line)
  }
  return logs
}

/** Rebuild an `ExecutionResult` from what the executor sent, keeping only the fields the host uses. */
function parseResult(raw: unknown): ExecutionResult {
  if (!isRecord(raw) || typeof raw.success !== 'boolean') {
    throw new ProtocolError('the result is malformed')
  }
  const logs = parseLogs(raw.logs)
  if (raw.success) return { success: true, value: raw.value, logs }
  const error = isRecord(raw.error) ? raw.error : {}
  return {
    success: false,
    error: {
      name: text(error.name, 'Error', MAX_NAME_CHARS),
      message: text(error.message, 'Execution failed', MAX_TEXT_CHARS),
      ...(typeof error.stack === 'string' && {
        stack: error.stack.slice(0, MAX_TEXT_CHARS),
      }),
      ...(typeof error.code === 'string' && {
        code: error.code.slice(0, MAX_NAME_CHARS),
      }),
    },
    logs,
  }
}

export function parseExecutorMessage(raw: unknown): ExecutorMessage {
  if (!isRecord(raw)) throw new ProtocolError('a message is not an object')
  switch (raw.type) {
    case 'ready':
      return { type: 'ready' }
    case 'call': {
      const { id, name } = raw
      if (
        typeof id !== 'number' ||
        !Number.isSafeInteger(id) ||
        typeof name !== 'string'
      ) {
        throw new ProtocolError('a tool call is malformed')
      }
      return { type: 'call', id, name, args: raw.args }
    }
    case 'done':
      return { type: 'done', result: parseResult(raw.result) }
    default:
      throw new ProtocolError('a message has an unknown type')
  }
}
