import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { toolDefinition } from '@tanstack/ai'
import { createMCPServer } from '../../src/server/create-server'

const serverUrl = 'https://mcp.example.com/mcp'

type JsonRpcResult = {
  result?: {
    content?: Array<{ type: string; text?: string }>
    isError?: boolean
  }
  error?: { message?: string }
}

// A spec 2026 request needs no session, so the call sees the same path a
// host takes: one tools/call, answered in JSON or as one event-stream frame.
async function callTool(
  server: { fetch(request: Request): Promise<Response> },
  name: string,
  args: Record<string, unknown>,
): Promise<JsonRpcResult> {
  const response = await server.fetch(
    new Request(serverUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
  )
  const text = await response.text()
  if (response.headers.get('content-type')?.includes('application/json')) {
    return JSON.parse(text) as JsonRpcResult
  }
  const data = text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.slice('data: '.length).trim())[0]
  if (data === undefined) throw new Error(`No event in: ${text}`)
  return JSON.parse(data) as JsonRpcResult
}

function titleTool(
  execute: (args: { title: string; flag?: boolean | undefined }) => unknown,
) {
  return toolDefinition({
    name: 'store',
    description: 'Store a title',
    inputSchema: z.object({
      title: z.string().trim().min(1),
      flag: z.boolean().default(false),
    }),
  }).server(async (args) => execute(args))
}

function titleServer(
  execute: (args: { title: string; flag?: boolean | undefined }) => unknown,
) {
  return createMCPServer({
    name: 'titles',
    version: '1.0.0',
    tools: [titleTool(execute)],
  })
}

describe('createMCPServer input schema', () => {
  it('runs a tool on the parsed input, with transforms and defaults applied', async () => {
    const run = vi.fn((_args: unknown) => 'stored')
    const result = await callTool(titleServer(run), 'store', {
      title: '  padded  ',
    })

    expect(result.result?.isError).toBeFalsy()
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0]?.[0]).toEqual({ title: 'padded', flag: false })
  })

  it('answers a refused input as a tool error and does not run the tool', async () => {
    const run = vi.fn((_args: unknown) => 'stored')
    const result = await callTool(titleServer(run), 'store', { title: '   ' })

    expect(result.result?.isError).toBe(true)
    expect(result.result?.content?.[0]?.text).toContain('title')
    expect(run).not.toHaveBeenCalled()
  })

  it('keeps a JSON Schema input as it is', async () => {
    const run = vi.fn((_args: unknown) => 'stored')
    const server = createMCPServer({
      name: 'plain',
      version: '1.0.0',
      tools: [
        toolDefinition({
          name: 'store',
          description: 'Store a title',
          inputSchema: {
            type: 'object',
            properties: { title: { type: 'string' } },
            required: ['title'],
          },
        }).server(async (args) => run(args)),
      ],
    })

    const result = await callTool(server, 'store', { title: ' padded ' })

    expect(result.result?.isError).toBeFalsy()
    expect(run).toHaveBeenCalledWith({ title: ' padded ' })
  })
})
