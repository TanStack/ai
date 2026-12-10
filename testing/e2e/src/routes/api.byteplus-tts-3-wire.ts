import { createFileRoute } from '@tanstack/react-router'
import { generateSpeech } from '@tanstack/ai'
import { createBytePlusSpeech } from '@tanstack/ai-byteplus'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const DUMMY_KEY = 'sk-e2e-test-dummy-key'

/**
 * Seed TTS 3.0 is a different endpoint from Seed Audio 1.0, which the `tts`
 * feature covers. This route drives `generateSpeech()` with
 * `dola-seed-tts-3.0` against the TTS 3.0 branch of `byteplusTTSMount` in
 * `global-setup.ts`. The mount answers 400 unless the request has the TTS 3.0
 * shape, and it splits the audio over two JSONL events.
 */
export const Route = createFileRoute('/api/byteplus-tts-3-wire')({
  server: {
    handlers: {
      POST: async () => {
        const adapter = createBytePlusSpeech('dola-seed-tts-3.0', DUMMY_KEY, {
          baseURL: LLMOCK_DEFAULT_BASE,
        })
        try {
          const result = await generateSpeech({
            threadId: 'byteplus-tts-3-wire',
            adapter,
            text: 'Welcome to the guitar store.',
          })
          return Response.json({
            ok: true,
            audio: result.audio,
            format: result.format,
            contentType: result.contentType,
          })
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    },
  },
})
