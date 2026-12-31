import type { UIMessage } from './types'

function validDate(value: unknown): Date | undefined {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? undefined : value
  if (typeof value !== 'string') return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

export function normalizeMessageDates(message: UIMessage): UIMessage {
  const rawMsgDate: unknown = message.createdAt
  const msgDate = validDate(rawMsgDate)
  const msgDateUnchanged =
    (msgDate === undefined && rawMsgDate === undefined) ||
    Object.is(rawMsgDate, msgDate)

  let partsChanged = false
  const parts = message.parts.map((part) => {
    if (part.type !== 'tool-result') return part
    const rawPartDate: unknown = part.createdAt
    const date = validDate(rawPartDate)
    if (
      (date === undefined && rawPartDate === undefined) ||
      Object.is(rawPartDate, date)
    ) {
      return part
    }
    partsChanged = true
    const { createdAt: _ignored, ...rest } = part
    return date ? { ...rest, createdAt: date } : rest
  })

  if (msgDateUnchanged && !partsChanged) {
    return message
  }
  const nextParts = partsChanged ? parts : message.parts
  if (msgDateUnchanged) {
    return { ...message, parts: nextParts }
  }
  const { createdAt: _ignored, ...rest } = message
  return msgDate
    ? { ...rest, parts: nextParts, createdAt: msgDate }
    : { ...rest, parts: nextParts }
}

export function normalizeMessagesDates(
  messages: Array<UIMessage>,
): Array<UIMessage> {
  let changed = false
  const next = messages.map((message) => {
    const normalized = normalizeMessageDates(message)
    if (normalized !== message) changed = true
    return normalized
  })
  return changed ? next : messages
}
