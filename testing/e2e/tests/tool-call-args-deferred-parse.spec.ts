import { ChatClient, defaultJSONParser } from '@tanstack/ai-client'
import { expect, test } from '@playwright/test'
import { EventType } from '@tanstack/ai'
import type { StreamChunk } from '@tanstack/ai'

test.describe('deferred partial tool-call argument parsing (#1963)', () => {
  test('ChatClient streams many TOOL_CALL_ARGS deltas without running the default partial JSON parser', async () => {
    const expected = {
      path: 'src/output.txt',
      content: 'x'.repeat(2_000),
    }
    const payload = JSON.stringify(expected)

    let parseCalls = 0
    let parsedChars = 0
    const originalParse = defaultJSONParser.parse
    const client = new ChatClient({
      threadId: 'thread-1963',
      connection: {
        async *connect(): AsyncIterable<StreamChunk> {
          const baseTs = 1_700_000_000_000
          yield {
            type: EventType.RUN_STARTED,
            runId: 'run-1963',
            threadId: 'thread-1963',
            timestamp: baseTs,
          }
          yield {
            type: EventType.TEXT_MESSAGE_START,
            messageId: 'msg-1963',
            role: 'assistant',
            timestamp: baseTs + 1,
          }
          yield {
            type: EventType.TOOL_CALL_START,
            toolCallId: 'tc-1963',
            toolCallName: 'writeFile',
            parentMessageId: 'msg-1963',
            timestamp: baseTs + 2,
          }
          let step = 3
          for (let i = 0; i < payload.length; i += 10) {
            yield {
              type: EventType.TOOL_CALL_ARGS,
              toolCallId: 'tc-1963',
              delta: payload.slice(i, i + 10),
              timestamp: baseTs + step,
            }
            step += 1
          }
          yield {
            type: EventType.TOOL_CALL_END,
            toolCallId: 'tc-1963',
            timestamp: baseTs + step,
          }
          yield {
            type: EventType.RUN_FINISHED,
            runId: 'run-1963',
            threadId: 'thread-1963',
            finishReason: 'stop',
            timestamp: baseTs + step + 1,
          }
        },
      },
    })

    try {
      defaultJSONParser.parse = (jsonString: string) => {
        parseCalls += 1
        parsedChars += jsonString.length
        return originalParse.call(defaultJSONParser, jsonString)
      }
      await client.sendMessage('write the file')

      expect(parseCalls).toBe(0)
      expect(parsedChars).toBe(0)

      const assistant = client.getMessages().find((m) => m.role === 'assistant')
      const toolPart = assistant?.parts.find((p) => p.type === 'tool-call')

      expect(toolPart).toBeDefined()
      expect(toolPart?.state).toBe('input-complete')
      expect(toolPart?.arguments).toBe(payload)
      expect(toolPart?.input).toEqual(expected)
    } finally {
      defaultJSONParser.parse = originalParse
      client.dispose()
    }
  })
})
