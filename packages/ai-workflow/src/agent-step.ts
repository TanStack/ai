import {
  EventType,
  createSubagentId,
  createSubagentSink,
  runAgentStream,
  validateJsonSchema,
  validateWithStandardSchema,
  withTanstackMetadata,
} from '@tanstack/ai'
import { AI_AGENT_META_KEY, AI_STREAM_CHUNK_EVENT } from './constants'
import type {
  ChatResult,
  DefinedAgent,
  InferSchemaType,
  SchemaInput,
  StreamChunk,
} from '@tanstack/ai'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { StepOptions, WorkflowCtx } from '@tanstack/workflow-core'

type AgentInput<TAgent extends DefinedAgent> = TAgent extends {
  inputSchema?: infer TSchema
}
  ? TSchema extends StandardSchemaV1
    ? StandardSchemaV1.InferInput<TSchema>
    : TSchema extends SchemaInput
      ? InferSchemaType<TSchema>
      : undefined
  : undefined

type AgentResult<TAgent extends DefinedAgent> =
  // oxlint-disable-next-line typescript/no-explicit-any
  TAgent extends DefinedAgent<any, any, infer TSchema, any, any, infer TResult>
    ? TSchema extends SchemaInput
      ? InferSchemaType<TSchema>
      : unknown extends TResult
        ? string
        : TResult extends ChatResult | AsyncIterable<StreamChunk>
          ? string
          : TResult
    : never

export interface AgentStepOptions extends StepOptions {
  /** The AI conversation ID. Defaults to the Workflow run ID. */
  threadId?: string
}

/** Run a bounded AI agent as a Workflow checkpoint. */
export function agentStep<TAgent extends DefinedAgent>(
  ctx: Pick<WorkflowCtx, 'step' | 'emit' | 'runId'>,
  id: string,
  agent: TAgent,
  input: NoInfer<AgentInput<TAgent>>,
  options: AgentStepOptions = {},
): Promise<AgentResult<TAgent>> {
  const { threadId = ctx.runId, ...stepOptions } = options
  return ctx.step(
    id,
    async (step) => {
      const checked = await validate(agent.inputSchema, input, 'input')
      // The checkpoint ID is stable. Each execution needs a new stream ID,
      // including after recovery when the Workflow attempt counter starts over.
      const runId = `${step.id}:${createSubagentId()}`
      const sink = createSubagentSink()
      const stream = runAgentStream(
        agent,
        {
          input: checked,
          messages: [],
          threadId,
          runId,
          parentRunId: ctx.runId,
          subagentRunId: runId,
          abortSignal: step.signal,
        },
        sink,
      )

      const emit = (chunk: StreamChunk) =>
        ctx.emit(AI_STREAM_CHUNK_EVENT, {
          chunk: withTanstackMetadata(chunk, {
            workflowRunId: ctx.runId,
            stepId: id,
            attempt: step.attempt,
            attemptId: runId,
          }),
        })

      let text = ''
      let result: unknown
      let finished:
        | Extract<StreamChunk, { type: EventType.SUBAGENT_FINISHED }>
        | undefined
      try {
        for await (const chunk of stream) {
          step.signal.throwIfAborted()
          if ('subagentRunId' in chunk && chunk.subagentRunId === runId) {
            if (chunk.type === EventType.SUBAGENT_ERROR) {
              throw new Error(chunk.message, { cause: chunk })
            }
            if (chunk.type === EventType.SUBAGENT_FINISHED) {
              if (
                chunk.outcome?.type === 'suspended' ||
                sink.interrupts.length
              ) {
                throw new Error(
                  `Agent "${agent.name}" requires input. Use Workflow approvals between agent steps or run the agent in a Harness session.`,
                )
              }
              finished = chunk
              continue
            }
            if (chunk.type === EventType.TEXT_MESSAGE_CONTENT)
              text += chunk.delta
            if (
              chunk.type === EventType.CUSTOM &&
              chunk.name === 'structured-output.complete' &&
              typeof chunk.value === 'object' &&
              chunk.value !== null &&
              'object' in chunk.value
            ) {
              result = chunk.value.object
            }
          }
          emit(chunk)
        }

        if (!finished) throw new Error(`Agent "${agent.name}" did not finish.`)
        if (finished.result !== undefined) result = finished.result
        const output = await validate(
          agent.outputSchema,
          result === undefined ? text : result,
          'output',
        )
        step.signal.throwIfAborted()
        emit(finished)
        return output as AgentResult<TAgent>
      } catch (error) {
        emit({
          type: EventType.SUBAGENT_ERROR,
          subagentRunId: runId,
          message: error instanceof Error ? error.message : String(error),
          timestamp: Date.now(),
        })
        throw error
      }
    },
    {
      ...stepOptions,
      meta: { ...stepOptions.meta, [AI_AGENT_META_KEY]: agent.name },
    },
  )
}

async function validate(
  schema: SchemaInput | undefined,
  value: unknown,
  label: string,
): Promise<unknown> {
  if (schema === undefined) return value
  if (typeof schema === 'object' && '~standard' in schema) {
    const result = await validateWithStandardSchema(schema, value)
    if (result.success) return result.data
    throw new Error(
      `Invalid agent ${label}: ${result.issues.map((issue) => issue.message).join(', ')}`,
    )
  }
  const result = validateJsonSchema(schema, value)
  if (result.issues) {
    throw new Error(
      `Invalid agent ${label}: ${result.issues.map((issue) => issue.message).join(', ')}`,
    )
  }
  return result.value
}
