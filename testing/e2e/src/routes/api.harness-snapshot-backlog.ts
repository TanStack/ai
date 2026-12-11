import { createFileRoute } from '@tanstack/react-router'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createHarnessHost, defineHarness, logIdOf } from '@tanstack/ai-harness'
import { NO_OWNER_EPOCH, memoryPersistence } from '@tanstack/ai-persistence'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const DUMMY_KEY = 'sk-ant-e2e-test-dummy-key'
const THREAD = 'e2e-harness-snapshot-backlog'
/** The byte limit of the host: over one turn, under the backlog. */
const SNAPSHOT_BYTES = 10_000

/**
 * A log with 20 KB of records and no snapshot, then one harness turn on a
 * host with `saveSnapshotAfter: { bytes: 10_000 }`. The turn writes far less
 * than 10 KB. The route returns the text, the seq of the backlog, and the seq
 * of the snapshot after the turn (`null` when the host wrote none).
 */
export const Route = createFileRoute('/api/harness-snapshot-backlog')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const testId = new URL(request.url).searchParams.get('testId')
        const persistence = memoryPersistence()
        const logId = logIdOf({ logId: THREAD })
        await persistence.stores.log.append({
          logId,
          seq: 1,
          epoch: NO_OWNER_EPOCH,
          records: [{ type: 'e2e/backlog', text: 'x'.repeat(20_000) }],
        })
        const host = createHarnessHost({
          persistence,
          log: { saveSnapshotAfter: { bytes: SNAPSHOT_BYTES } },
        })
        try {
          const session = await host.open(
            defineHarness({
              name: 'e2e/harness-snapshot-backlog',
              adapter: createAnthropicChat('claude-sonnet-5-5', DUMMY_KEY, {
                baseURL: LLMOCK_DEFAULT_BASE,
                ...(testId ? { defaultHeaders: { 'X-Test-Id': testId } } : {}),
              }),
            }),
            { threadId: THREAD },
          )
          const { text } = await session.send(
            '[harness-snapshot-backlog] say hello',
          )
          await session.close()
          const snapshot = await persistence.stores.log.getSnapshot({ logId })
          return Response.json({
            text,
            backlogSeq: 1,
            snapshotSeq: snapshot?.seq ?? null,
          })
        } catch (error) {
          return Response.json({
            error: error instanceof Error ? error.message : String(error),
          })
        } finally {
          await host.close()
        }
      },
    },
  },
})
