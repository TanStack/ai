/**
 * This oracle owns managed MCP discovery on the text and structured streams
 * of chat(). It checks the public chunks, the outcome and the connections
 * after the stream drains, through runChatEngine and runStreamingStructuredOutputImpl.
 *
 * chat({ mcp, ...options }) // → server snapshots only in development
 *                           // → each snapshot belongs to a started run
 *                           // → the answer or discovery error survives, clients close
 *                           // → each server has its own tools and error
 *
 * A server can answer tools/list even when its optional description throws.
 * Losing the answer or leaving that connection open would make inspection
 * change the run. A failed listing on the other server must stay there.
 *
 * For every managed stream, only development sends diagnostics. For every
 * snapshot, the run has started and the snapshot names that run. For every
 * discovery, inspection preserves the answer or original error and cleanup.
 * For every server shown, its tools and error belong to that server.
 * Decision by Jack Herrington (GitHub jherr), 2026-12-31.
 *
 * The plan supplies two independent sources. The second can fail, with or
 * without a handler. We vary the first source's metadata independently.
 * The model predicts the answer from the discovery policy, and the listings
 * from the two sources. The driver reads each snapshot in stream order.
 * Neither adjacency nor a particular number of updates is required.
 *
 * Limits: one model answer, default close policy, no handoff. The client
 * callback and real pool are checked in their packages.
 */
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import { vi } from 'vitest'
import { z } from 'zod'
import { chat } from '../src/activities/chat/index'
import { createMockAdapter, ev } from './test-utils'
import type { StreamChunk } from '../src/types'

const authority =
  'Decision by Jack Herrington (GitHub jherr), 2026-12-31. Managed MCP with chat() and Devtools, MCP Servers.'
const limits =
  'Two sources, one model answer, default close policy. No handoff, resume or cancellation.'
const histories = {
  enumerated: ['development', 'production', 'test', undefined].flatMap((env) =>
    ['text', 'structured'].flatMap((path) =>
      ['ok', 'skip', 'fail'].flatMap((discovery) =>
        [false, true].map((unreadable) => ({
          env,
          path,
          discovery,
          unreadable,
        })),
      ),
    ),
  ),
  states: [
    'development',
    'production',
    'test',
    'unset',
    'text',
    'structured',
    'ok',
    'skip',
    'fail',
    'unreadable',
    'readable',
  ],
}
type Plan = (typeof histories.enumerated)[number]
const reached = (p: Plan) => [
  p.env ?? 'unset',
  p.path,
  p.discovery,
  p.unreadable ? 'unreadable' : 'readable',
]
const label = (p: Plan) => reached(p).join(' ')
const failure = 'listing failed'
const answer = '{"ok":true}'

async function driver(
  p: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const closed: Array<string> = []
  const original = new Error(failure)
  const clients = ['a', 'b'].map((name) => ({
    serverInfo: { name, version: '1' },
    getInfo() {
      return { prefix: this.prefix }
    },
    get prefix() {
      if (p.unreadable && name === 'a') throw new Error('metadata unavailable')
      return name
    },
    async tools() {
      if (name === 'b' && p.discovery !== 'ok') throw original
      return [
        {
          __toolSide: 'server' as const,
          name,
          description: name,
          execute: async () => name,
        },
      ]
    },
    async close() {
      closed.push(name)
    },
  }))
  const { adapter } = createMockAdapter({
    iterations: [
      [
        ev.runStarted(),
        ev.textStart(),
        ev.textContent(answer),
        ev.textEnd(),
        ev.runFinished(),
      ],
    ],
    structuredOutput: async () => ({ data: { ok: true }, rawText: answer }),
  })
  const options = {
    adapter,
    threadId: 'thread-1',
    runId: 'run-1',
    messages: [{ role: 'user' as const, content: 'go' }],
    mcp: {
      clients,
      ...(p.discovery === 'skip' && { onDiscoveryError: () => {} }),
    },
  }
  const chunks: Array<StreamChunk | undefined> = []
  let error = ''
  vi.stubEnv('NODE_ENV', p.env)
  try {
    const stream =
      p.path === 'text'
        ? chat(options)
        : chat({
            ...options,
            outputSchema: z.object({ ok: z.boolean() }),
            stream: true,
          })
    for await (const chunk of stream) chunks.push(chunk)
  } catch (e) {
    error = e === original ? 'original' : 'unexpected'
  } finally {
    vi.unstubAllEnvs()
  }

  let runId: string | undefined
  let text = ''
  let structured = ''
  for (const c of chunks) {
    // Report a missing chunk as a broken stream, even if the next event is valid.
    if (!c) {
      error = 'invalid chunk'
      continue
    }
    if (c.type === 'RUN_STARTED') {
      runId = c.runId
      observe('start', [c.threadId, c.runId, Number.isFinite(c.timestamp)])
    }
    if (c.type === 'RUN_FINISHED' || c.type === 'RUN_ERROR') runId = undefined
    if (c.type === 'TEXT_MESSAGE_CONTENT') text += c.delta
    if (c.type === 'CUSTOM' && c.name === 'structured-output.complete')
      structured = c.value.raw
    if (c.type === 'CUSTOM' && c.name === 'mcp:state') {
      observe('scope', [runId, c.value.runId])
      observe(
        'servers',
        c.value.servers.map(
          (s: {
            name?: string
            tools: Array<{ name: string }>
            error?: string
          }) => [s.name, s.tools.map((t) => t.name), s.error],
        ),
      )
    }
  }
  observe('outcome', [
    error,
    p.path === 'text' ? text : structured,
    closed.sort(),
    chunks.at(-1)?.type === 'RUN_FINISHED',
  ])
}

const shared = { histories, driver, reached, label }
const visibility = 'diagnostic visibility'
oracleProperty({
  ...shared,
  id: 'chat-mcp/visibility',
  law: {
    statement:
      'For every managed stream the MCP tab gets server state in development only.',
    authority,
    limits,
  },
  owns: [
    'src/activities/chat/index.ts#applyMcpToStream',
    'src/activities/chat/index.ts#withMcpState',
  ],
  model: (p: Plan) => p.env === 'development',
  check: (_, trace, expected) =>
    differs(
      'servers',
      visibility,
      trace.some((o) => o.checkpoint === 'servers'),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: 'missing development state',
      law: visibility,
      history: { enumerated: 0 },
      corrupt: (trace) => trace.filter((o) => o.checkpoint !== 'servers'),
    },
  ],
})

const lifecycle = 'diagnostic run'
oracleProperty({
  ...shared,
  id: 'chat-mcp/run',
  law: {
    statement:
      'For every snapshot its run has started and its id is the public run id.',
    authority,
    limits,
  },
  owns: [
    'src/activities/chat/index.ts#applyMcpToStream',
    'src/activities/chat/index.ts#withMcpState',
  ],
  model: (p: Plan) => p.discovery !== 'fail' || p.env === 'development',
  check: (_, trace, started) => {
    const starts = trace
      .filter((o) => o.checkpoint === 'start')
      .map((o) => o.value)
    const invalid = differs(
      'start',
      lifecycle,
      starts,
      started ? [['thread-1', 'run-1', true]] : [],
    )
    if (invalid) return invalid
    for (const o of trace)
      if (o.checkpoint === 'scope') {
        const mismatch = differs('scope', lifecycle, o.value, [
          'run-1',
          'run-1',
        ])
        if (mismatch) return mismatch
      }
    return pass
  },
  calibrations: [
    {
      name: 'snapshot before start',
      law: lifecycle,
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'scope' ? { ...o, value: [undefined, 'run-1'] } : o,
        ),
    },
  ],
})

const cleanup = 'discovery outcome'
oracleProperty({
  ...shared,
  id: 'chat-mcp/outcome',
  law: {
    statement:
      'For every managed stream diagnostics preserve the answer or the original discovery failure and close each source.',
    authority,
    limits,
  },
  owns: [
    'src/activities/chat/index.ts#runChatEngine',
    'src/activities/chat/index.ts#runStreamingStructuredOutputImpl',
  ],
  model: (p: Plan) =>
    p.discovery === 'fail'
      ? ['original', '', ['a', 'b'], false]
      : ['', answer, ['a', 'b'], true],
  check: (_, trace, expected) =>
    differs(
      'outcome',
      cleanup,
      trace.find((o) => o.checkpoint === 'outcome')?.value,
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: 'connection left open',
      law: cleanup,
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'outcome'
            ? { ...o, value: ['', answer, ['b'], true] }
            : o,
        ),
    },
  ],
})

const owners = 'server ownership'
oracleProperty({
  ...shared,
  id: 'chat-mcp/ownership',
  law: {
    statement:
      'For every listed server only its own tools and discovery error appear.',
    authority,
    limits,
  },
  owns: [
    'src/activities/chat/index.ts#applyMcpToStream',
    'src/activities/chat/index.ts#withMcpState',
  ],
  model: (p: Plan) => [
    ['a', ['a'], undefined],
    p.discovery === 'ok' ? ['b', ['b'], undefined] : ['b', [], failure],
  ],
  check: (_, trace, expected) => {
    for (const o of trace)
      if (o.checkpoint === 'servers') {
        const mismatch = differs('servers', owners, o.value, expected)
        if (mismatch) return mismatch
      }
    return pass
  },
  calibrations: [
    {
      name: 'one server claims both tools',
      law: owners,
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'servers'
            ? {
                ...o,
                value: [
                  ['a', ['a', 'b'], undefined],
                  ['b', [], undefined],
                ],
              }
            : o,
        ),
    },
  ],
})
