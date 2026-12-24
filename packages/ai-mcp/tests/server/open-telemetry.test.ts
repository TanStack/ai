import type * as McpSdk from '@modelcontextprotocol/server'
import { describe, expect, it, vi } from 'vitest'
import { createMCPServer } from '../../src/server/create-server'

const sdkOptions = vi.hoisted(() => [] as Array<unknown>)

vi.mock('@modelcontextprotocol/server', async (importOriginal) => {
  const sdk = await importOriginal<typeof McpSdk>()
  class RecordingMcpServer extends sdk.McpServer {
    constructor(...args: ConstructorParameters<typeof sdk.McpServer>) {
      sdkOptions.push(args[1])
      super(...args)
    }
  }
  return { ...sdk, McpServer: RecordingMcpServer }
})

function initialize() {
  return new Request('https://mcp.example.com/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      },
    }),
  })
}

describe('createMCPServer openTelemetry', () => {
  it('passes openTelemetry to the SDK McpServer', async () => {
    for (const openTelemetry of [true, false, undefined]) {
      sdkOptions.length = 0
      const server = createMCPServer({
        name: 'weather',
        version: '1.0.0',
        sessions: 'memory',
        openTelemetry,
      })

      await server.handle(initialize())

      expect(sdkOptions).not.toHaveLength(0)
      for (const options of sdkOptions) {
        expect(options).toMatchObject({ openTelemetry })
      }
    }
  })
})
