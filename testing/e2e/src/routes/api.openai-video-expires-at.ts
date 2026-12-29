import { createFileRoute } from '@tanstack/react-router'
import { generateVideo } from '@tanstack/ai'
import { createOpenaiVideo } from '@tanstack/ai-openai'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const EXPIRES_AT_SECONDS = 1_767_000_000

export const Route = createFileRoute('/api/openai-video-expires-at')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const scenario =
          new URL(request.url).searchParams.get('scenario') ?? 'seconds'
        const expiresAt = scenario === 'null' ? null : EXPIRES_AT_SECONDS

        const adapter = createOpenaiVideo('sora-2', DUMMY_KEY, {
          fetch: async (_url, init) => {
            if (init?.method === 'POST') {
              return new Response(
                JSON.stringify({ id: 'vid_e2e_1', status: 'queued' }),
                {
                  status: 200,
                  headers: { 'content-type': 'application/json' },
                },
              )
            }
            return new Response(
              JSON.stringify({
                id: 'vid_e2e_1',
                object: 'video',
                status: 'completed',
                url: 'https://cdn.example/video.mp4',
                expires_at: expiresAt,
              }),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              },
            )
          },
        })

        let resultValue: Record<string, unknown> | undefined
        for await (const chunk of generateVideo({
          adapter,
          threadId: 'openai-video-expires-at',
          prompt: 'a calm ocean sunset',
          stream: true,
          pollingInterval: 10,
        })) {
          if (chunk.type === 'CUSTOM' && chunk.name === 'generation:result') {
            resultValue = chunk.value as Record<string, unknown>
          }
        }

        const hasExpiresAt = Boolean(resultValue && 'expiresAt' in resultValue)
        const rawExpiresAt = resultValue?.expiresAt
        const expiresAtIso =
          rawExpiresAt instanceof Date
            ? rawExpiresAt.toISOString()
            : typeof rawExpiresAt === 'string'
              ? rawExpiresAt
              : null

        return Response.json({
          url: resultValue?.url ?? null,
          hasExpiresAt,
          expiresAt: expiresAtIso,
        })
      },
    },
  },
})
