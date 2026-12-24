export function sse(lines: Array<string>) {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line))
      controller.close()
    },
  })
}

/** An OpenAI Responses stream that completes with `output`. */
export function openaiEvents<T>(id: string, output: Array<T>) {
  return [
    {
      type: 'response.created',
      response: { id, object: 'response', status: 'in_progress', output: [] },
    },
    {
      type: 'response.completed',
      response: {
        id,
        object: 'response',
        status: 'completed',
        output,
        usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
      },
    },
  ]
}

export function openaiStream(id: string, output: Array<unknown>) {
  const events = openaiEvents(id, output)
  return () => eventStream(events)
}

export function eventStream(events: ReturnType<typeof openaiEvents>) {
  return sse([
    ...events.map((event) => `data: ${JSON.stringify(event)}\n\n`),
    'data: [DONE]\n\n',
  ])
}

export const OPENAI_ANSWER = {
  type: 'message',
  id: 'msg_cu_e2e',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text: 'Done.', annotations: [] }],
}

/** An Anthropic Messages stream. */
export function anthropicStream(events: Array<{ type: string }>) {
  return () =>
    sse(
      events.map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      ),
    )
}

export const ANTHROPIC_START = {
  type: 'message_start',
  message: {
    id: 'msg_cu_e2e',
    type: 'message',
    role: 'assistant',
    content: [],
    model: 'claude-opus-5-5',
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 5, output_tokens: 0 },
  },
}

export function anthropicEnd(stopReason: string) {
  return [
    {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: 'message_stop' },
  ]
}

/** The blocks of one toolset call of the `computer` toolset. */
export function toolsetCall(
  index: number,
  id: string,
  name: string,
  input: unknown,
) {
  return [
    {
      type: 'content_block_start',
      index,
      content_block: {
        type: 'tool_use',
        id,
        name,
        toolset_name: 'computer',
        input: {},
      },
    },
    {
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    },
    { type: 'content_block_stop', index },
  ]
}
