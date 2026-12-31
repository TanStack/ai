import { EventType } from '../../../types'
import { withTanstackMetadata } from '../../../utilities/merge-metadata'
import type { AdapterYieldChunk } from '../../../utilities/adapter-yield-chunk'
import type { RunFinishedEvent } from '../../../types'
import type { ModelCallTurn } from './types'

/** The JSON of a text turn for structured output. */
function parseTurnJson(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(
      'onBeforeModelCall returned text that is not JSON. With outputSchema, a text turn must be the JSON of the object.',
    )
  }
}

/**
 * The chunks of a model call that a middleware answered with `onBeforeModelCall`.
 * They have the order an adapter sends: run start, the text or the tool
 * calls, run end.
 */
export function modelCallChunks(
  turn: ModelCallTurn,
  call: {
    runId: string
    threadId: string
    model: string
    answeredBy: string
    createId: (prefix: string) => string
    parentMessageId?: string
    /** The run that this run continues, as an adapter sends it. */
    parentRunId?: string
    /**
     * The adapter sends structured output as a `structured-output.complete`
     * event. A text turn then sends that event too, with its text as JSON.
     */
    structuredOutputEvent?: boolean
  },
) {
  if (!('text' in turn) && turn.toolCalls.length === 0) {
    throw new Error(
      'onBeforeModelCall returned no tool calls. Return a text turn, or return nothing to call the model.',
    )
  }
  const { runId, threadId, model } = call
  const timestamp = Date.now()
  const chunks: Array<AdapterYieldChunk> = [
    {
      type: EventType.RUN_STARTED,
      runId,
      threadId,
      model,
      timestamp,
      ...(call.parentRunId ? { parentRunId: call.parentRunId } : {}),
    },
  ]
  if ('text' in turn) {
    const messageId = call.createId('msg')
    chunks.push(
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: 'assistant',
        model,
        timestamp,
      },
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId,
        delta: turn.text,
        model,
        timestamp,
      },
      { type: EventType.TEXT_MESSAGE_END, messageId, model, timestamp },
    )
    if (call.structuredOutputEvent) {
      chunks.push({
        type: EventType.CUSTOM,
        name: 'structured-output.complete',
        value: { object: parseTurnJson(turn.text), raw: turn.text, messageId },
        timestamp,
      })
    }
  } else {
    for (const [index, toolCall] of turn.toolCalls.entries()) {
      const toolCallId = call.createId('call')
      chunks.push(
        {
          type: EventType.TOOL_CALL_START,
          toolCallId,
          toolCallName: toolCall.name,
          parentMessageId: call.parentMessageId,
          model,
          timestamp,
          index,
          ...(toolCall.metadata && { metadata: toolCall.metadata }),
        },
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId,
          delta: JSON.stringify(toolCall.input ?? {}),
          model,
          timestamp,
        },
        { type: EventType.TOOL_CALL_END, toolCallId, model, timestamp },
      )
    }
  }
  const finishReason = 'text' in turn ? 'stop' : 'tool_calls'
  const finished: RunFinishedEvent = {
    type: EventType.RUN_FINISHED,
    runId,
    threadId,
    model,
    timestamp,
    finishReason,
  }
  chunks.push(
    withTanstackMetadata(finished, {
      finishReason,
      model,
      answeredBy: call.answeredBy,
    }),
  )
  return chunks
}
