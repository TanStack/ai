import { createServer } from 'node:http'
import { z } from 'zod'
import {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server'
import type { IncomingMessage, Server } from 'node:http'

/** Copy the Node request headers into Web `Headers`. */
function webHeaders(req: IncomingMessage) {
  const headers = new Headers()
  const entries = Object.entries(req.headersDistinct)
  for (const [name, values] of entries) {
    for (const value of values ?? []) headers.append(name, value)
  }
  return headers
}

/**
 * A local MCP server behind OAuth, like Notion's or Linear's: protected
 * resource metadata, authorization server metadata, dynamic client
 * registration, a token endpoint, and an `echo` tool.
 *
 * - The code `code-1` gives `access-1` and `refresh-1`.
 * - The code `code-2` gives only `access-1` (no refresh token, expiry, or scope).
 * - The refresh token `refresh-1` gives `access-2` (and no new refresh token).
 * - With `clientSecret`, there is no client registration, and a token request
 *   must carry this secret.
 * - With `rotateRefreshTokens`, each refresh token works one time: `refresh-1`
 *   gives `access-2` and `refresh-2`, and so on.
 * - `revoke(token)` makes the MCP endpoint refuse a token.
 */
export async function startProtectedServer(
  options: {
    /** Advertise that callbacks carry `iss` (RFC 9207), as Linear does. */
    issParameter?: boolean
    /** The secret of the one client that this server knows. */
    clientSecret?: string
    /** Give a new refresh token with each refresh, and refuse the old one. */
    rotateRefreshTokens?: boolean
    /** Advertise that a client ID can be the URL of a metadata document. */
    clientMetadataDocument?: boolean
  } = {},
) {
  const seen = {
    registrations: [] as Array<Record<string, unknown>>,
    tokenRequests: [] as Array<URLSearchParams>,
  }
  const valid = new Set(['access-1'])
  /** The number of the refresh token that works, with `rotateRefreshTokens`. */
  let current = 1
  let base = ''
  const readBody = async (req: IncomingMessage) => {
    const chunks: Array<Buffer> = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks).toString('utf8')
  }
  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', base)
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(value))
      }
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return json(200, {
          resource: `${base}/mcp`,
          authorization_servers: [base],
        })
      }
      if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
        return json(200, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          ...(options.clientSecret
            ? {}
            : { registration_endpoint: `${base}/register` }),
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: [
            options.clientSecret ? 'client_secret_post' : 'none',
          ],
          ...(options.issParameter
            ? { authorization_response_iss_parameter_supported: true }
            : {}),
          ...(options.clientMetadataDocument
            ? { client_id_metadata_document_supported: true }
            : {}),
        })
      }
      if (url.pathname === '/register' && req.method === 'POST') {
        const metadata = JSON.parse(await readBody(req))
        seen.registrations.push(metadata)
        return json(201, { ...metadata, client_id: 'client-1' })
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        const form = new URLSearchParams(await readBody(req))
        seen.tokenRequests.push(form)
        if (
          options.clientSecret &&
          form.get('client_secret') !== options.clientSecret
        ) {
          return json(401, { error: 'invalid_client' })
        }
        if (
          form.get('grant_type') === 'authorization_code' &&
          form.get('code') === 'code-1'
        ) {
          return json(200, {
            access_token: 'access-1',
            refresh_token: 'refresh-1',
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'read write',
          })
        }
        if (
          form.get('grant_type') === 'authorization_code' &&
          form.get('code') === 'code-2'
        ) {
          return json(200, { access_token: 'access-1', token_type: 'Bearer' })
        }
        if (
          options.rotateRefreshTokens &&
          form.get('grant_type') === 'refresh_token'
        ) {
          if (form.get('refresh_token') !== `refresh-${current}`) {
            return json(400, { error: 'invalid_grant' })
          }
          current++
          valid.add(`access-${current}`)
          return json(200, {
            access_token: `access-${current}`,
            refresh_token: `refresh-${current}`,
            token_type: 'Bearer',
          })
        }
        if (
          form.get('grant_type') === 'refresh_token' &&
          form.get('refresh_token') === 'refresh-1'
        ) {
          valid.add('access-2')
          return json(200, { access_token: 'access-2', token_type: 'Bearer' })
        }
        return json(400, { error: 'invalid_grant' })
      }
      if (url.pathname === '/mcp') {
        const token = (req.headers.authorization ?? '').replace(/^Bearer /, '')
        if (!valid.has(token)) {
          res.writeHead(401, {
            'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
          })
          res.end()
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405).end()
          return
        }
        const mcp = new McpServer({ name: 'protected', version: '1.0.0' })
        mcp.registerTool(
          'echo',
          {
            description: 'Echo text',
            inputSchema: z.object({ text: z.string() }),
            annotations: { readOnlyHint: true },
          },
          async ({ text }) => ({
            content: [{ type: 'text' as const, text: `echo: ${text}` }],
          }),
        )
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        })
        await mcp.connect(transport)
        const response = await transport.handleRequest(
          new Request(url, {
            method: req.method,
            headers: webHeaders(req),
            body: await readBody(req),
          }),
        )
        res.writeHead(response.status, Object.fromEntries(response.headers))
        res.end(await response.text())
        return
      }
      res.writeHead(404).end()
    })()
  })
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  )
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  return {
    url: `${base}/mcp`,
    /** The `issuer` of the authorization server metadata. */
    issuer: base,
    seen,
    revoke: (token: string) => valid.delete(token),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
