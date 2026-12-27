import { expect, test } from './fixtures'

/**
 * The built-in tools of `createHarnessMcpServer` refuse arguments they do
 * not know, also inside a `chat` attachment or a `resolve` decision. `chat`
 * lists no `path` attachment on a server with no `filePaths`.
 * See `src/routes/api.harness-mcp-strict.ts`.
 */

type CallResult = {
  isError?: boolean
  content?: Array<{ type: string; text?: string }>
}

const textOf = (result: CallResult) =>
  result.content?.map((block) => block.text ?? '').join('\n') ?? ''

test.describe('harness MCP server: strict built-in inputs', () => {
  test('runs valid calls and refuses unknown arguments and path attachments', async ({
    request,
    testId,
  }) => {
    const res = await request.post(
      `/api/harness-mcp-strict?testId=${encodeURIComponent(testId)}`,
    )
    expect(res.ok()).toBe(true)
    const result = await res.json()
    expect(result.error ?? null).toBeNull()

    expect(result.chatInput.additionalProperties).toBe(false)
    const kinds = result.chatInput.properties.attachments.items.anyOf
    expect(
      kinds.map((kind: { required: Array<string> }) => kind.required[0]),
    ).toEqual(['url', 'data'])
    for (const kind of kinds) expect(kind.additionalProperties).toBe(false)

    expect(result.valid.isError ?? false).toBe(false)
    expect(textOf(result.valid)).toContain('A small red dot.')

    for (const refused of [
      result.unknownArgument,
      result.attachmentUnknown,
      result.pathAttachment,
    ]) {
      expect(refused.isError).toBe(true)
      expect(textOf(refused)).toContain('Invalid arguments for tool chat')
    }

    expect(result.decisionUnknown.isError).toBe(true)
    expect(textOf(result.decisionUnknown)).toContain(
      'Invalid arguments for tool resolve',
    )

    expect(result.status.isError ?? false).toBe(false)
    expect(result.statusUnknown.isError).toBe(true)
    expect(textOf(result.statusUnknown)).toContain(
      'Invalid arguments for tool status',
    )
  })
})
