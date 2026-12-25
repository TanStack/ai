import { test, expect } from './fixtures'

/**
 * A `tools/call` input is parsed with the tool's own schema before the tool runs.
 *
 * `api.mcp-input-server` advertises two tools whose schema JSON Schema cannot
 * describe: `echo_trimmed` has a `.trim()` transform and a `.default(false)`
 * field, and `strict_title` trims before `.min(1)`. The MCP SDK validates the
 * JSON Schema view of the schema, so before the fix the tools received the raw
 * arguments: the spaces survived and a blank title ran.
 *
 * `api.mcp-input-test?schema` calls both tools over HTTP with
 * `createMCPClient`, so the assertions are on what the tools returned and on
 * the error the server raised, not on what a route says it sent.
 */

type CallToolResult = {
  content?: Array<{ type: string; text?: string }>
  isError?: boolean
}

function firstText(result: CallToolResult): string {
  return result.content?.find((block) => block.type === 'text')?.text ?? ''
}

test.describe('mcp input schema: the server parses before the tool runs', () => {
  test('a transform and a default reach the tool, a refused input is an error', async ({
    request,
  }) => {
    const res = await request.get('/api/mcp-input-test?schema')
    const body = await res.text()
    expect(res.ok(), body).toBe(true)
    const result = JSON.parse(body) as {
      trimmed: CallToolResult
      refused: CallToolResult
    }

    // `{"title":"  padded  "}` passes the advertised JSON Schema and reaches the
    // tool as `padded`, with the `.default(false)` flag filled in.
    expect(result.trimmed.isError).toBeFalsy()
    expect(firstText(result.trimmed)).toBe('padded|false')

    // `{"title":"   "}` passes JSON Schema (`minLength` counts the spaces) and
    // the tool's own schema refuses it, naming the field.
    expect(result.refused.isError).toBe(true)
    expect(firstText(result.refused)).toContain('title')
  })
})
