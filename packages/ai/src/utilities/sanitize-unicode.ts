import type { SystemPrompt } from '../system-prompts'
import type {
  ContentPart,
  ModelMessage,
  ModelMessageBlock,
  ToolCall,
} from '../types'

const stringIsWellFormed = (
  String.prototype as { isWellFormed?: (this: string) => boolean }
).isWellFormed

function isWellFormedString(text: string): boolean {
  return stringIsWellFormed
    ? stringIsWellFormed.call(text)
    : !/[\uD800-\uDFFF]/.test(text)
}

/** Remove lone UTF-16 surrogates. Keep valid pairs unchanged. */
export function sanitizeUnicode(text: string): string {
  if (isWellFormedString(text)) return text
  return text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '',
  )
}

/** Sanitize decoded argument strings. Keep original JSON bytes when nothing changes. */
export function sanitizeJsonArguments(argumentsJson: string): string {
  if (
    isWellFormedString(argumentsJson) &&
    (!argumentsJson.includes('\\u') || !/\\u[dD][89a-fA-F]/.test(argumentsJson))
  ) {
    return argumentsJson
  }
  try {
    JSON.parse(argumentsJson)
    return argumentsJson.replace(/"(?:\\.|[^"\\])*"/g, (token) => {
      const decoded: unknown = JSON.parse(token)
      if (typeof decoded !== 'string') return token
      const clean = sanitizeUnicode(decoded)
      return clean === decoded ? token : JSON.stringify(clean)
    })
  } catch {
    return argumentsJson
  }
}

/**
 * Clean string content that has a block order map. Each text block is
 * cleaned on its own, so the map lengths still match the content.
 */
function sanitizeOrderedContent(
  content: string,
  order: Array<ModelMessageBlock>,
): { content: string; blockOrder: Array<ModelMessageBlock> } {
  if (isWellFormedString(content)) {
    return { content, blockOrder: order }
  }
  let offset = 0
  let clean = ''
  const blockOrder: Array<ModelMessageBlock> = []
  for (const block of order) {
    if (block.type !== 'text') {
      blockOrder.push(block)
      continue
    }
    const text = sanitizeUnicode(content.slice(offset, offset + block.length))
    offset += block.length
    clean += text
    if (text.length > 0) blockOrder.push({ ...block, length: text.length })
  }
  return {
    content: clean + sanitizeUnicode(content.slice(offset)),
    blockOrder,
  }
}

function sanitizeContentParts(
  parts: Array<ContentPart> | null,
): Array<ContentPart> | null {
  if (!parts) return null
  let nextParts: Array<ContentPart> | null = null
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part && part.type === 'text') {
      const clean = sanitizeUnicode(part.content)
      if (clean !== part.content) {
        if (!nextParts) nextParts = parts.slice()
        nextParts[i] = { ...part, content: clean }
      }
    }
  }
  return nextParts ?? parts
}

function sanitizeToolCalls(
  toolCalls: Array<ToolCall> | undefined,
): Array<ToolCall> | undefined {
  if (!toolCalls) return undefined
  let nextToolCalls: Array<ToolCall> | null = null
  for (let i = 0; i < toolCalls.length; i++) {
    const toolCall = toolCalls[i]
    if (!toolCall) continue
    // Adapters accept object arguments and stringify them later.
    const rawArguments = toolCall.function.arguments
    if (typeof rawArguments !== 'string') continue
    const cleanArgs = sanitizeJsonArguments(rawArguments)
    if (cleanArgs !== toolCall.function.arguments) {
      if (!nextToolCalls) nextToolCalls = toolCalls.slice()
      nextToolCalls[i] = {
        ...toolCall,
        function: {
          ...toolCall.function,
          arguments: cleanArgs,
        },
      }
    }
  }
  return nextToolCalls ?? toolCalls
}

function sanitizeMessage(message: ModelMessage): ModelMessage {
  let nextContent: ModelMessage['content'] = message.content
  let nextBlockOrder = message.blockOrder
  let contentChanged = false

  if (typeof message.content === 'string') {
    if (message.blockOrder) {
      const cleaned = sanitizeOrderedContent(
        message.content,
        message.blockOrder,
      )
      if (
        cleaned.content !== message.content ||
        cleaned.blockOrder !== message.blockOrder
      ) {
        nextContent = cleaned.content
        nextBlockOrder = cleaned.blockOrder
        contentChanged = true
      }
    } else {
      const clean = sanitizeUnicode(message.content)
      if (clean !== message.content) {
        nextContent = clean
        contentChanged = true
      }
    }
  } else if (message.content) {
    const cleanParts = sanitizeContentParts(message.content)
    if (cleanParts !== message.content) {
      nextContent = cleanParts
      contentChanged = true
    }
  }

  const nextToolCalls = sanitizeToolCalls(message.toolCalls)
  const toolCallsChanged = nextToolCalls !== message.toolCalls

  if (!contentChanged && !toolCallsChanged) {
    return message
  }

  return {
    ...message,
    content: nextContent,
    ...(nextBlockOrder !== undefined ? { blockOrder: nextBlockOrder } : {}),
    ...(nextToolCalls !== undefined ? { toolCalls: nextToolCalls } : {}),
  }
}

/**
 * Remove lone surrogates from the text `chat()` sends to a provider. A lone
 * surrogate is invalid UTF-8 / JSON on the wire, so providers reject the
 * whole request.
 */
export function sanitizeProviderRequest(
  messages: Array<ModelMessage>,
  systemPrompts: Array<SystemPrompt> | undefined,
): {
  messages: Array<ModelMessage>
  systemPrompts: Array<SystemPrompt> | undefined
} {
  let nextMessages: Array<ModelMessage> | null = null
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (!msg) continue
    const cleanMsg = sanitizeMessage(msg)
    if (cleanMsg !== msg) {
      if (!nextMessages) nextMessages = messages.slice()
      nextMessages[i] = cleanMsg
    }
  }

  let nextPrompts: Array<SystemPrompt> | undefined = systemPrompts
  if (systemPrompts) {
    let clonedPrompts: Array<SystemPrompt> | null = null
    for (let i = 0; i < systemPrompts.length; i++) {
      const prompt = systemPrompts[i]
      if (prompt === undefined) continue
      if (typeof prompt === 'string') {
        const clean = sanitizeUnicode(prompt)
        if (clean !== prompt) {
          if (!clonedPrompts) clonedPrompts = systemPrompts.slice()
          clonedPrompts[i] = clean
        }
      } else {
        const clean = sanitizeUnicode(prompt.content)
        if (clean !== prompt.content) {
          if (!clonedPrompts) clonedPrompts = systemPrompts.slice()
          clonedPrompts[i] = { ...prompt, content: clean }
        }
      }
    }
    if (clonedPrompts) nextPrompts = clonedPrompts
  }

  return {
    messages: nextMessages ?? messages,
    systemPrompts: nextPrompts,
  }
}
