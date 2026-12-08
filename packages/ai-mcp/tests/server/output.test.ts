import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { isCallToolResult } from '@modelcontextprotocol/server'
import { toolDefinition } from '@tanstack/ai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createMCPServer } from '../../src/server/create-server'
import { mcpToolResult, parseToolOutput } from '../../src/server/output'

const serverUrl = new URL('https://mcp.example.com/mcp')

async function withClient(
  server: { fetch(request: Request): Promise<Response> },
  run: (client: Client) => Promise<void>,
) {
  const client = new Client({ name: 'tester', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(serverUrl, {
    fetch: async (input, init) => {
      const request = new Request(input, init)
      return server.fetch(request)
    },
  })
  await client.connect(transport)
  try {
    await run(client)
  } finally {
    await client.close()
  }
}

describe('parseToolOutput CallToolResult', () => {
  it('parses structuredContent with a transform outputSchema', async () => {
    const content = [{ type: 'text' as const, text: 'counted' }]
    const parsed = await parseToolOutput(
      {
        name: 'count',
        outputSchema: z.object({
          n: z.string().transform(Number).pipe(z.number()),
        }),
      },
      { content, structuredContent: { n: '3' } },
      isCallToolResult,
    )
    expect(parsed).toEqual({
      content,
      structuredContent: { n: 3 },
    })
  })

  it('throws when structuredContent fails the outputSchema', async () => {
    await expect(
      parseToolOutput(
        {
          name: 'broken',
          outputSchema: z.object({ n: z.number() }),
        },
        {
          content: [{ type: 'text' as const, text: 'bad' }],
          structuredContent: { n: 'x' },
        },
        isCallToolResult,
      ),
    ).rejects.toThrow(
      'Tool broken returned output that does not match its outputSchema',
    )
  })

  it('parses structuredContent of an mcpToolResult on the wire', async () => {
    const server = createMCPServer({
      name: 'result',
      version: '1.0.0',
      tools: [
        toolDefinition({
          name: 'count',
          description: 'Returns content blocks and structuredContent',
          inputSchema: z.object({}),
          outputSchema: z.object({
            n: z.string().transform(Number).pipe(z.number()),
          }),
        }).server(async () =>
          mcpToolResult({
            content: [{ type: 'text', text: 'counted' }],
            structuredContent: JSON.parse('{"n":"3"}'),
          }),
        ),
      ],
    })

    await withClient(server, async (client) => {
      const result = await client.callTool({ name: 'count', arguments: {} })
      expect(result.content).toEqual([{ type: 'text', text: 'counted' }])
      expect(result.structuredContent).toEqual({ n: 3 })
      expect(result.isError).not.toBe(true)
    })
  })

  it('returns a tool error when structuredContent fails the outputSchema on the wire', async () => {
    const server = createMCPServer({
      name: 'result',
      version: '1.0.0',
      tools: [
        toolDefinition({
          name: 'broken',
          description: 'Returns structuredContent that fails its schema',
          inputSchema: z.object({}),
          outputSchema: z.object({ n: z.number() }),
        }).server(async () =>
          mcpToolResult({
            content: [{ type: 'text', text: 'bad' }],
            structuredContent: JSON.parse('{"n":"x"}'),
          }),
        ),
      ],
    })

    await withClient(server, async (client) => {
      const called = await client.callTool({ name: 'broken', arguments: {} })
      expect(called.isError).toBe(true)
      expect(JSON.stringify(called.content)).toContain(
        'Tool broken returned output that does not match its outputSchema',
      )
    })
  })
})
