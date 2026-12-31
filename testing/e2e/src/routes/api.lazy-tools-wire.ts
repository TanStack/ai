import { createFileRoute } from '@tanstack/react-router'
import {
  DISCOVERY_TOOL_NAME,
  chat,
  createChatOptions,
  toolDefinition,
} from '@tanstack/ai'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { z } from 'zod'
import type {
  ChatMiddleware,
  LazyToolsConfig,
  ModelMessage,
} from '@tanstack/ai'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const DUMMY_KEY = 'sk-e2e-test-dummy-key'

/**
 * Wire-format coverage for the lazy-tools `lazyToolsConfig.includeDescription`
 * knob.
 *
 * The synthetic discovery tool (`__lazy__tool__discovery__`) is what carries
 * the lazy-tool catalog. Its `description` is rendered per `includeDescription`
 * (`'none'` default / `'first-sentence'` / `'full'`) and sent to the provider
 * as part of the `tools` array — but with aimock the model never reflects that
 * text back to the browser, so the only place to observe it end-to-end is the
 * provider request itself.
 *
 * This route drives the OpenAI chat adapter with two `lazy: true` tools and a
 * caller-chosen `includeDescription`, against aimock, so the companion spec can
 * inspect aimock's journal (`GET /v1/_requests`) and assert the discovery
 * tool's catalog description actually crossed the wire with the configured
 * detail level. The model response is irrelevant to the assertion.
 *
 * With `catalog=search` the catalog lists no names, and the scripted model
 * finds `check_stock` with a query, then calls it. The 11 reports share two
 * words with that query, so `check_stock` is found only if a rare word counts
 * more than common ones.
 */
const searchInventory = toolDefinition({
  name: 'search_inventory',
  description: 'Search the guitar inventory by keyword. Returns matches.',
  inputSchema: z.object({ query: z.string() }),
  lazy: true,
}).server(async () => JSON.stringify({ ok: true }))

const checkStock = toolDefinition({
  name: 'check_stock',
  description: 'Check stock level for a guitar. Returns quantity on hand.',
  inputSchema: z.object({ guitarId: z.number() }),
  lazy: true,
}).server(async () => JSON.stringify({ ok: true }))

const reports = Array.from({ length: 11 }, (_, index) =>
  toolDefinition({
    name: `report_${index}`,
    description: 'Get the current report.',
    inputSchema: z.object({}),
    lazy: true,
  }).server(async () => JSON.stringify({ ok: true })),
)

const VALID_INCLUDE = new Set<
  NonNullable<LazyToolsConfig['includeDescription']>
>(['none', 'first-sentence', 'full'])

export const Route = createFileRoute('/api/lazy-tools-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url)
        const testId = url.searchParams.get('testId') ?? undefined
        const rawInclude = url.searchParams.get('includeDescription')
        const includeDescription =
          rawInclude != null &&
          VALID_INCLUDE.has(
            rawInclude as NonNullable<LazyToolsConfig['includeDescription']>,
          )
            ? (rawInclude as NonNullable<LazyToolsConfig['includeDescription']>)
            : 'none'

        // `catalog=search` lists no names: the model finds a tool by query.
        const search = url.searchParams.get('catalog') === 'search'
        const initRestore = url.searchParams.get('mode') === 'init-restore'

        const adapter = createOpenaiChat('gpt-5.5', DUMMY_KEY, {
          baseURL: `${LLMOCK_DEFAULT_BASE}/v1`,
          defaultHeaders: testId ? { 'X-Test-Id': testId } : undefined,
        })

        const executedTools: Array<string> = []
        const trackCheckStock = toolDefinition({
          name: 'check_stock',
          description:
            'Check stock level for a guitar. Returns quantity on hand.',
          inputSchema: z.object({ guitarId: z.number() }),
          lazy: true,
        }).server(async () => {
          executedTools.push('check_stock')
          return JSON.stringify({ ok: true, quantity: 3 })
        })

        const formatStock = toolDefinition({
          name: 'format_stock',
          description: 'Format stock output.',
          inputSchema: z.object({}),
        }).server(async () => JSON.stringify({ formatted: true }))

        const priorDiscoveryHistory: Array<ModelMessage> = [
          { role: 'user', content: 'Discover check_stock' },
          {
            role: 'assistant',
            content: null,
            toolCalls: [
              {
                id: 'disc_prior_e2e',
                type: 'function',
                function: {
                  name: DISCOVERY_TOOL_NAME,
                  arguments: JSON.stringify({ toolNames: ['check_stock'] }),
                },
              },
            ],
          },
          {
            role: 'tool',
            toolCallId: 'disc_prior_e2e',
            content: JSON.stringify({
              tools: [
                {
                  name: 'check_stock',
                  description:
                    'Check stock level for a guitar. Returns quantity on hand.',
                },
              ],
            }),
          },
          { role: 'assistant', content: 'Discovered check_stock.' },
        ]

        const middleware: Array<ChatMiddleware> = initRestore
          ? [
              {
                name: 'e2e-init-restore',
                onConfig: (ctx, config) =>
                  ctx.phase === 'init'
                    ? {
                        messages: [
                          ...priorDiscoveryHistory,
                          ...config.messages,
                        ],
                        tools: [...config.tools, formatStock],
                      }
                    : undefined,
              },
            ]
          : []

        let text = ''
        try {
          for await (const chunk of chat({
            threadId: 'lazy-tools-wire',
            ...createChatOptions({ adapter }),
            messages: [
              {
                role: 'user',
                content: initRestore
                  ? '[lazy-wire-init-restore] check guitar stock'
                  : search
                    ? '[lazy-wire-search] find the tool that checks stock'
                    : '[lazy-wire] discover and describe inventory tools',
              },
            ],
            tools: [
              searchInventory,
              initRestore ? trackCheckStock : checkStock,
              ...(search ? reports : []),
            ],
            middleware,
            lazyToolsConfig: search
              ? { catalog: 'search' }
              : { includeDescription },
          })) {
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
              text += chunk.delta
            }
          }
        } catch (error) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        return new Response(JSON.stringify({ ok: true, executedTools, text }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    },
  },
})
