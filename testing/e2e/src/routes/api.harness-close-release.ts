import { createFileRoute } from '@tanstack/react-router'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createHarnessHost, defineHarness, logIdOf } from '@tanstack/ai-harness'
import {
  memoryLogState,
  memoryLogStore,
  memoryPersistence,
} from '@tanstack/ai-persistence'
import type { LogStore } from '@tanstack/ai-persistence'

/**
 * A host that shuts down after an idle session closed. Host A answers one
 * prompt and its idle session closes at once, so its log gives its
 * ownership up on its own. Its store writes that release slowly. The route
 * awaits `hostA.close()`, then asks the database, as another host, whether
 * it can take the thread now. One `POST` runs it all.
 *
 * A custom `fetch` answers with a canned Anthropic stream, so no aimock
 * fixture is needed.
 */

const MODEL = 'claude-sonnet-5-5'

const reply = (text: string) =>
  [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [],
        model: MODEL,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 0 },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: 'message_stop' },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')

/**
 * `store`, whose ownership releases wait for `letGo` before they write.
 * `started` resolves when the first release begins.
 */
function slowReleases(store: LogStore, letGo: Promise<void>) {
  let markStarted = () => {}
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const log = new Proxy(store, {
    get(target, key) {
      if (key === 'releaseOwnership') {
        return async (claim: Parameters<LogStore['releaseOwnership']>[0]) => {
          markStarted()
          await letGo
          await target.releaseOwnership(claim)
        }
      }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { log, started }
}

async function run() {
  const threadId = `e2e-harness-close-release-${crypto.randomUUID()}`
  const logId = logIdOf({ logId: threadId })
  // Two hosts on one database: two log stores on one memory backend.
  const state = memoryLogState()
  let letGo = () => {}
  const held = new Promise<void>((resolve) => {
    letGo = resolve
  })
  const { log, started } = slowReleases(memoryLogStore({ state }), held)
  const otherHost = memoryLogStore({ state })

  const hostA = createHarnessHost({
    persistence: { stores: { ...memoryPersistence().stores, log } },
    lifecycle: { closeIdleSessionsAfterMs: 0 },
  })
  const harness = defineHarness({
    name: 'e2e/harness-close-release',
    adapter: createAnthropicChat(MODEL, 'sk-ant-e2e-test-dummy-key', {
      fetch: async () =>
        new Response(reply('Hello.'), {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    }),
  })
  const session = await hostA.open(harness, { threadId })
  await session.send('Hi.', { inputId: 'i1' })
  await session.settled({ inputId: 'i1' })
  await session.close()
  await started

  // The store writes the release one macrotask after the shutdown starts.
  setTimeout(letGo, 0)
  await hostA.close()

  const claim = await otherHost.acquireOwnership({
    logId,
    harness: 'e2e/harness-close-release',
    ownerId: 'host-b',
    ttlMs: 60_000,
  })
  if (claim) {
    await otherHost.releaseOwnership({
      logId,
      ownerId: 'host-b',
      epoch: claim.epoch,
    })
  }
  return Response.json({ otherHostCanTake: claim !== null })
}

export const Route = createFileRoute('/api/harness-close-release')({
  server: {
    handlers: {
      POST: () => run(),
    },
  },
})
