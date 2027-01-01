let mockInstance: any = null
let startPromise: Promise<any> | null = null

// aimock forwards Bedrock bearer auth from the SDK. Only give the local
// recorder a real key, never a replay server or a custom mock URL.
const recorderURL = 'http://127.0.0.1:4010'
export function bedrockRecordingKey(
  baseURL = process.env.LLMOCK_URL || recorderURL,
) {
  if (process.env.LLMOCK_RECORD !== 'true' || baseURL !== recorderURL) {
    return undefined
  }
  return (
    process.env.BEDROCK_API_KEY?.trim() ||
    process.env.AWS_BEARER_TOKEN_BEDROCK?.trim() ||
    undefined
  )
}

export async function ensureLLMock() {
  if (!process.env.LLMOCK_RECORD) {
    return null
  }

  if (mockInstance) return mockInstance
  if (startPromise) return startPromise

  startPromise = (async () => {
    const { LLMock } = await import('@copilotkit/aimock')

    // aimock 1.17+ moved the record options under `record: RecordConfig`.
    // Provider keys must come from RecordProviderKey — `elevenlabs` is in that
    // union so we can proxy api.elevenlabs.io for music + SFX recording when
    // ELEVENLABS_API_KEY is set.
    mockInstance = new LLMock({
      port: 4010,
      host: '127.0.0.1',
      logLevel: 'info',
      record: {
        providers: {
          openai: process.env.OPENAI_API_KEY,
          anthropic: process.env.ANTHROPIC_API_KEY,
          gemini: process.env.GOOGLE_API_KEY,
          bedrock: bedrockRecordingKey()
            ? 'https://bedrock-runtime.us-east-1.amazonaws.com'
            : undefined,
          ollama: 'http://localhost:11434',
          elevenlabs: process.env.ELEVENLABS_API_KEY,
        },
        fixturePath: './fixtures/recorded',
      },
    })

    await mockInstance.start()
    console.log(`[llmock] Record mode started at http://127.0.0.1:4010`)
    return mockInstance
  })()

  return startPromise
}
