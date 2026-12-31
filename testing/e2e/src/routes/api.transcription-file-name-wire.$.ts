import { createFileRoute } from '@tanstack/react-router'
import { generateTranscription } from '@tanstack/ai'
import { createGroqTranscription } from '@tanstack/ai-groq'
import { createLovableTranscription } from '@tanstack/ai-lovable'
import { createOpenaiTranscription } from '@tanstack/ai-openai'

/**
 * The file name and type of a transcription upload, as the provider gets it.
 *
 * POST /api/transcription-file-name-wire/run transcribes a few recordings
 * with the OpenAI, Groq, and Lovable adapters. Each adapter's `baseURL` is
 * the aimock `/transcription-file-name` mount, which answers with the name
 * and type of the uploaded file as the transcript text.
 */

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'

const bytes = Uint8Array.from([1, 2, 3])

const recordings = {
  'webm-blob': () => new Blob([bytes], { type: 'audio/webm;codecs=opus' }),
  'mp4-blob': () => new Blob([bytes], { type: 'audio/mp4' }),
  'm4a-data-url': () => 'data:audio/x-m4a;base64,AQID',
}

export const Route = createFileRoute('/api/transcription-file-name-wire/$')({
  server: {
    handlers: {
      POST: async ({ params }) => {
        const path = params._splat ?? ''
        if (path !== 'run') {
          return Response.json(
            { error: `Unknown path ${path}` },
            { status: 404 },
          )
        }

        const baseURL = `${LLMOCK_DEFAULT_BASE}/transcription-file-name`
        type Audio = string | Blob
        const transcribers: Record<string, (audio: Audio) => Promise<string>> =
          {
            openai: async (audio) =>
              (
                await generateTranscription({
                  adapter: createOpenaiTranscription(
                    'gpt-4o-transcribe',
                    'sk-e2e',
                    { baseURL },
                  ),
                  audio,
                  threadId: 'transcription-file-name-wire',
                })
              ).text,
            groq: async (audio) =>
              (
                await generateTranscription({
                  adapter: createGroqTranscription(
                    'whisper-large-v3',
                    'gsk-e2e',
                    { baseURL },
                  ),
                  audio,
                  threadId: 'transcription-file-name-wire',
                })
              ).text,
            lovable: async (audio) =>
              (
                await generateTranscription({
                  adapter: createLovableTranscription(
                    'openai/gpt-4o-mini-transcribe',
                    'lovable-e2e',
                    { baseURL },
                  ),
                  audio,
                  threadId: 'transcription-file-name-wire',
                })
              ).text,
          }
        try {
          const uploads: Record<string, Record<string, string>> = {}
          for (const [provider, transcribe] of Object.entries(transcribers)) {
            uploads[provider] = {}
            for (const [name, recording] of Object.entries(recordings)) {
              uploads[provider][name] = await transcribe(recording())
            }
          }
          return Response.json({ uploads })
        } catch (error) {
          return Response.json({
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    },
  },
})
