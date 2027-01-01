import { createBytePlusSpeech } from '@tanstack/ai-byteplus'
import { generateSpeech } from '@tanstack/ai'
import type { GenerationMiddleware } from '@tanstack/ai'
import { createElevenLabsSpeech } from '@tanstack/ai-elevenlabs'
import { createCartesiaSpeech } from '@tanstack/ai-cartesia'
import { test, expect } from './fixtures'
import {
  fillTextInput,
  clickGenerate,
  waitForGenerationComplete,
  featureUrl,
} from './helpers'
import { providersFor } from './test-matrix'

for (const model of ['seed-audio-1.0', 'dola-seed-tts-3.0'] as const) {
  test(`BytePlus ${model} rejects NaN speed before sending speech`, async ({
    testId,
  }) => {
    let requests = 0
    const adapter = createBytePlusSpeech(model, 'e2e-dummy', {
      fetch: async () => {
        requests++
        return new Response(null, { status: 400 })
      },
    })
    await expect(
      generateSpeech({ threadId: testId, adapter, text: 'Hello', speed: NaN }),
    ).rejects.toThrow(/speed/)
    expect(requests).toBe(0)
  })
}

for (const format of ['wav', 'pcm'] as const) {
  test(`cartesia -- generates ${format} audio`, async ({
    testId,
    aimockPort,
  }) => {
    const result = await generateSpeech({
      threadId: testId,
      adapter: createCartesiaSpeech('sonic-3.6', 'e2e-dummy', {
        baseURL: `http://127.0.0.1:${aimockPort}`,
        defaultHeaders: { 'X-Test-Id': testId },
      }),
      text: 'welcome to the guitar store',
      voice: 'test-voice',
      format,
    })
    const audio = Buffer.from(result.audio, 'base64')
    expect(result.format).toBe(format)
    expect(result.contentType).toBe(`audio/${format}`)
    if (format === 'wav') {
      expect(audio.toString('ascii', 0, 4)).toBe('RIFF')
      expect(audio.readUInt32LE(24)).toBe(44100)
    } else expect(audio).toEqual(Buffer.alloc(32))
  })
}

test.describe('elevenlabs -- tts formats', () => {
  test('rejects NaN stability before sending speech', async ({ testId }) => {
    let requests = 0
    const adapter = createElevenLabsSpeech('eleven_v3', 'e2e-dummy', {
      fetch: async () => {
        requests++
        return new Response(new Uint8Array([1]))
      },
    })
    await expect(
      generateSpeech({
        threadId: testId,
        adapter,
        text: 'Hello',
        voice: 'test-voice',
        modelOptions: { voiceSettings: { stability: Number.NaN } },
      }),
    ).rejects.toThrow(/voiceSettings\.stability/)
    expect(requests).toBe(0)
  })

  test('returns playable WAV from the PCM endpoint', async ({
    page,
    testId,
    aimockPort,
  }) => {
    const result = await generateSpeech({
      threadId: testId,
      adapter: createElevenLabsSpeech('eleven_v3', 'e2e-dummy', {
        baseURL: `http://127.0.0.1:${aimockPort}`,
        defaultHeaders: { 'X-Test-Id': testId },
      }),
      text: '[tts] WAV format regression',
      voice: 'test-voice',
      format: 'wav',
    })

    expect(result.format).toBe('wav')
    expect(result.contentType).toBe('audio/wav')
    const wav = Buffer.from(result.audio, 'base64')
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.readUInt32LE(24)).toBe(44100)
    expect(wav.readUInt32LE(40)).toBe(32)
    expect(wav.subarray(44)).toEqual(Buffer.alloc(32))

    const decoded = await page.evaluate(async (audio) => {
      const bytes = Uint8Array.from(atob(audio), (char) => char.charCodeAt(0))
      const context = new OfflineAudioContext(1, 16, 44100)
      const buffer = await context.decodeAudioData(bytes.buffer)
      return { channels: buffer.numberOfChannels, samples: buffer.length }
    }, result.audio)
    expect(decoded).toEqual({ channels: 1, samples: 16 })
  })

  for (const format of ['aac', 'flac'] as const) {
    test(`rejects unsupported ${format}`, async ({ testId, aimockPort }) => {
      await expect(
        generateSpeech({
          threadId: testId,
          adapter: createElevenLabsSpeech('eleven_v3', 'e2e-dummy', {
            baseURL: `http://127.0.0.1:${aimockPort}`,
            defaultHeaders: { 'X-Test-Id': testId },
          }),
          text: '[tts] unsupported format regression',
          voice: 'test-voice',
          format,
        }),
      ).rejects.toThrow(
        `ElevenLabs TTS does not support format '${format}'. Use mp3, pcm, opus, or wav.`,
      )
    })
  }
})

test('generateSpeech keeps caller abort connected during result transforms', async ({
  testId,
}) => {
  const controller = new AbortController()
  let markTransformStarted!: () => void
  const transformStarted = new Promise<void>((resolve) => {
    markTransformStarted = resolve
  })
  const middleware: GenerationMiddleware = {
    name: 'abort-aware-transform',
    onStart(ctx) {
      ctx.resultTransforms.push((_result, { middleware: transformContext }) => {
        const signal = transformContext.signal
        if (!signal) throw new Error('result transform has no abort signal')
        markTransformStarted()
        return new Promise<never>((_resolve, reject) => {
          const onAbort = () => {
            clearTimeout(timeout)
            reject(signal.reason)
          }
          const timeout = setTimeout(() => {
            signal.removeEventListener('abort', onAbort)
            reject(new Error('caller abort did not reach result transform'))
          }, 1_000)
          if (signal.aborted) {
            onAbort()
          } else {
            signal.addEventListener('abort', onAbort, { once: true })
          }
        })
      })
    },
  }

  const promise = generateSpeech({
    threadId: testId,
    adapter: {
      kind: 'tts',
      name: 'fake',
      model: 'fake-model',
      generateSpeech: async () => ({
        id: 'fake-1',
        model: 'fake-model',
        audio: 'QUJD',
        format: 'mp3',
      }),
    } as any,
    text: 'hello',
    abortSignal: controller.signal,
    timeout: 5_000,
    middleware: [middleware],
  })

  await transformStarted
  controller.abort(new DOMException('caller canceled', 'AbortError'))
  await expect(promise).rejects.toThrow('caller canceled')
})

for (const provider of providersFor('tts')) {
  test.describe(`${provider} -- tts`, () => {
    test('sse -- generates speech via SSE connection', async ({
      page,
      testId,
      aimockPort,
    }) => {
      await page.goto(featureUrl(provider, 'tts', testId, aimockPort, 'sse'))
      await fillTextInput(page, 'welcome to the guitar store')
      await clickGenerate(page)
      await waitForGenerationComplete(page)
      const audio = page.getByTestId('generated-audio')
      await expect(audio).toBeVisible()
    })

    test('http-stream -- generates speech via HTTP stream', async ({
      page,
      testId,
      aimockPort,
    }) => {
      await page.goto(
        featureUrl(provider, 'tts', testId, aimockPort, 'http-stream'),
      )
      await fillTextInput(page, 'welcome to the guitar store')
      await clickGenerate(page)
      await waitForGenerationComplete(page)
      const audio = page.getByTestId('generated-audio')
      await expect(audio).toBeVisible()
    })

    test('fetcher -- generates speech via server function', async ({
      page,
      testId,
      aimockPort,
    }) => {
      await page.goto(
        featureUrl(provider, 'tts', testId, aimockPort, 'fetcher'),
      )
      await fillTextInput(page, 'welcome to the guitar store')
      await clickGenerate(page)
      await waitForGenerationComplete(page)
      const audio = page.getByTestId('generated-audio')
      await expect(audio).toBeVisible()
    })
  })
}

// Dialogue and timestamps are adapter capabilities, not a feature every TTS
// provider has. Seed Audio 1.0 is the one wired end to end here: its mount
// validates the request the adapter builds (`references` + `@AudioN` markers)
// and answers with the real mixed-unit subtitle shape, so this covers the core
// `turns` / `timestamps` contract, not just the client plumbing.
//
// ElevenLabs has both capabilities but talks to `/v1/text-to-dialogue`, which
// aimock does not serve — that adapter's four-way endpoint branch is covered
// by unit tests instead.
test.describe('byteplus -- tts dialogue', () => {
  test('fetcher -- turns come back with per-turn segments and word alignment', async ({
    page,
    testId,
    aimockPort,
  }) => {
    await page.goto(
      featureUrl('byteplus', 'tts', testId, aimockPort, 'fetcher'),
    )
    await clickGenerate(page, 'generate-dialogue-button')
    await waitForGenerationComplete(page)

    await expect(page.getByTestId('generated-audio')).toBeVisible()
    // Two turns in, two segments out.
    await expect(page.getByTestId('segment-count')).toHaveText('2')
    await expect(page.getByTestId('alignment-unit')).toHaveText('word')
    // 11 words at 400ms = 4400ms, reported in ms by the provider and
    // converted to seconds by the adapter.
    await expect(page.getByTestId('alignment-end')).toHaveText('4.4')
  })

  test('sse -- turns survive the streaming transport', async ({
    page,
    testId,
    aimockPort,
  }) => {
    await page.goto(featureUrl('byteplus', 'tts', testId, aimockPort, 'sse'))
    await clickGenerate(page, 'generate-dialogue-button')
    await waitForGenerationComplete(page)

    await expect(page.getByTestId('segment-count')).toHaveText('2')
    await expect(page.getByTestId('alignment-unit')).toHaveText('word')
  })
})
