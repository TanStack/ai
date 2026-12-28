import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createOllamaEmbedding,
  ollamaEmbedding,
} from '../src/adapters/embedding'
import {
  createOllamaSummarize,
  ollamaSummarize,
} from '../src/adapters/summarize'
import { createOllamaChat, ollamaText } from '../src/adapters/text'

const mocks = vi.hoisted(() => {
  return {
    constructorSpy: vi.fn<(options: Record<string, unknown>) => void>(),
  }
})

vi.mock('ollama', () => {
  class Ollama {
    constructor(options: Record<string, unknown>) {
      mocks.constructorSpy(options)
    }
  }
  return { Ollama }
})

/** The options that the adapter gave to the Ollama client. */
function sdkClientOptions() {
  expect(mocks.constructorSpy).toHaveBeenCalledOnce()
  return mocks.constructorSpy.mock.calls[0]?.[0]
}

describe('Ollama defaultModelOptions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('text adapter stores the defaults and keeps them out of the client', () => {
    const adapter = createOllamaChat('llama3.2:latest', {
      host: 'http://remote:11434',
      defaultModelOptions: { keep_alive: '5m' },
    })

    expect(adapter.defaultModelOptions).toEqual({ keep_alive: '5m' })
    // The generated client sends. An SDK client exists only when one is passed in.
    expect(mocks.constructorSpy).not.toHaveBeenCalled()
  })

  it('embedding adapter stores the defaults and keeps them out of the client', () => {
    const adapter = createOllamaEmbedding('nomic-embed-text', {
      host: 'http://remote:11434',
      defaultModelOptions: { truncate: false },
    })

    expect(adapter.defaultModelOptions).toEqual({ truncate: false })
    expect(sdkClientOptions()).toEqual({
      host: 'http://remote:11434',
      headers: undefined,
    })
  })
})

describe('Ollama env-reading factories take defaultModelOptions', () => {
  it('ollamaText stores the defaults', () => {
    const adapter = ollamaText('llama3.2:latest', {
      defaultModelOptions: { keep_alive: '5m' },
    })

    expect(adapter.defaultModelOptions).toEqual({ keep_alive: '5m' })
  })

  it('ollamaEmbedding stores the defaults', () => {
    const adapter = ollamaEmbedding('nomic-embed-text', {
      defaultModelOptions: { truncate: false },
    })

    expect(adapter.defaultModelOptions).toEqual({ truncate: false })
  })

  it('ollamaSummarize exposes the defaults of its text adapter', () => {
    const adapter = ollamaSummarize('llama3.2:latest', {
      defaultModelOptions: { keep_alive: '5m' },
    })

    expect(adapter.defaultModelOptions).toEqual({ keep_alive: '5m' })
  })
})

describe('Ollama summarize host', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('OLLAMA_HOST', 'http://from-env:11434')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('ollamaSummarize uses the host option over OLLAMA_HOST', () => {
    ollamaSummarize('llama3.2', { host: 'http://remote:11434' })
    expect(sdkClientOptions()).toMatchObject({ host: 'http://remote:11434' })
  })

  it('ollamaSummarize falls back to OLLAMA_HOST', () => {
    ollamaSummarize('llama3.2')
    expect(sdkClientOptions()).toMatchObject({ host: 'http://from-env:11434' })
  })

  it('createOllamaSummarize uses the host option when no host is passed', () => {
    createOllamaSummarize('llama3.2', undefined, {
      host: 'http://remote:11434',
    })
    expect(sdkClientOptions()).toMatchObject({ host: 'http://remote:11434' })
  })

  it('createOllamaSummarize prefers the host argument', () => {
    createOllamaSummarize('llama3.2', 'http://arg:11434', {
      host: 'http://remote:11434',
    })
    expect(sdkClientOptions()).toMatchObject({ host: 'http://arg:11434' })
  })
})
