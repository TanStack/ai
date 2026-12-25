import { createRealtimeEventEmitter } from '@tanstack/ai'
import { AudioPlayer, AudioStreamer, base64ToArrayBuffer } from './utils'
import { GeminiLiveClient } from './client'
import type { LiveResponse } from './client'
import type { UsageMetadata } from '@google/genai'
import type {
  AnyClientTool,
  AudioVisualization,
  RealtimeAdapter,
  RealtimeConnection,
  RealtimeMessage,
  RealtimeMode,
  RealtimeToken,
} from '@tanstack/ai'
import type { GeminiRealtimeModel, GeminiRealtimeOptions } from './types'

/**
 * Map Gemini Live usage metadata to the realtime `usage` event payload.
 * Thinking tokens are reported apart from `responseTokenCount` but billed as
 * output, so completionTokens includes them (as buildGeminiUsage does).
 */
export function toRealtimeUsage(usage: UsageMetadata) {
  return {
    completionTokens:
      (usage.responseTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
    // Tool-use prompt tokens are input and counted in totalTokenCount.
    promptTokens:
      (usage.promptTokenCount ?? 0) + (usage.toolUsePromptTokenCount ?? 0),
    totalTokens: usage.totalTokenCount ?? 0,
  }
}

/**
 * Creates a Gemini realtime adapter for client-side use.
 *
 * @param options - Optional configuration
 * @returns A RealtimeAdapter for use with RealtimeClient
 *
 * @example
 * ```typescript
 * import { RealtimeClient } from '@tanstack/ai-client'
 * import { geminiRealtime } from '@tanstack/ai-gemini'
 *
 * const client = new RealtimeClient({
 *   getToken: () => fetch('/api/realtime-token').then(r => r.json()),
 *   adapter: geminiRealtime(),
 *   onGoAway: () => client.updateSession({ ... }) // Resume session with new config (available only for Gemini Live adapter)
 * })
 *
 * ```
 */
export function geminiRealtime(
  options: GeminiRealtimeOptions = {},
): RealtimeAdapter {
  return {
    provider: 'gemini',

    connect(
      token: RealtimeToken,
      clientTools?: ReadonlyArray<AnyClientTool>,
    ): Promise<RealtimeConnection> {
      return createWebSocketConnection(
        token,
        options.model,
        clientTools,
        options.muteMicWhileSpeaking ?? false,
      )
    },
  }
}

/**
 * Creates a WebSocket connection to Gemini's realtime API
 */
async function createWebSocketConnection(
  token: RealtimeToken,
  model: GeminiRealtimeModel = 'gemini-3.8-live',
  tools?: ReadonlyArray<AnyClientTool>,
  muteMicWhileSpeaking = false,
): Promise<RealtimeConnection> {
  const { emit, on: realtimeEventEmitterOn } = createRealtimeEventEmitter()

  // Current state
  let currentMode: RealtimeMode = 'idle'
  let currentMessageId: string | null = null
  let messageIdCounter = 0
  // With muteMicWhileSpeaking: the mic stays muted until the turn is
  // complete and the queued assistant audio has played.
  let turnComplete = true

  function unmuteWhenDone() {
    if (turnComplete && !audioPlayer.isPlaying) audioStreamer.setMuted(false)
  }

  function unmuteNow() {
    turnComplete = true
    audioStreamer.setMuted(false)
  }

  function generateMessageId(): string {
    return `gemini-msg-${Date.now()}-${++messageIdCounter}`
  }

  const client = new GeminiLiveClient(token.token, model, tools)

  let message: RealtimeMessage = {
    id: '',
    role: 'assistant',
    timestamp: 0,
    parts: [],
  }

  let pendingAssistantResponse = ''

  client.onClose = () => {
    emit('status_change', { status: 'idle' })
    emit('mode_change', { mode: 'idle' })
  }

  client.onError = (error) => {
    emit('error', { error })
    emit('status_change', { status: 'error' })
    emit('mode_change', { mode: 'idle' })
  }

  client.onReceiveResponse = (response: LiveResponse) => {
    switch (response.type) {
      case 'text':
        message.parts.push({
          type: 'text',
          content: response.data,
        })
        break
      case 'audio': {
        // Decode once, then reuse for both the stored message part and playback.
        const pcm = base64ToArrayBuffer(response.data.audioData)
        message.parts.push({
          type: 'audio',
          transcript: response.data.transcript,
          audioData: pcm,
        })
        if (muteMicWhileSpeaking) {
          turnComplete = false
          audioStreamer.setMuted(true)
        }
        if (currentMode !== 'speaking') {
          currentMode = 'speaking'
          emit('mode_change', { mode: 'speaking' })
        }
        audioPlayer.play(pcm).catch((error) => emit('error', { error }))
        break
      }
      case 'go_away':
        emit('go_away', { timeLeft: response.data.timeLeft })
        break
      case 'usage_metadata':
        emit('usage', toRealtimeUsage(response.data))
        break
      case 'input_transcription':
        if (response.data.finished && currentMode !== 'thinking') {
          currentMode = 'thinking'
          emit('mode_change', { mode: 'thinking' })
        }
        emit('transcript', {
          isFinal: response.data.finished,
          transcript: response.data.text,
          role: 'user',
        })
        break
      case 'output_transcription':
        pendingAssistantResponse += response.data.text
        emit('transcript', {
          isFinal: response.data.finished,
          transcript: pendingAssistantResponse,
          role: 'assistant',
        })
        break
      case 'interrupted':
        audioPlayer.interrupt()
        if (muteMicWhileSpeaking) unmuteNow()
        currentMode = 'listening'
        emit('mode_change', { mode: 'listening' })
        emit('interrupted', { messageId: currentMessageId ?? undefined })
        break
      case 'tool_call':
        for (const tool of response.data.functionCalls || []) {
          if (tool.id && tool.name) {
            emit('tool_call', {
              toolCallId: tool.id,
              input: tool.args,
              toolName: tool.name,
            })
          }
        }
        break
      case 'turn_complete':
        currentMessageId = generateMessageId()
        message.id = currentMessageId
        message.timestamp = Date.now()
        message.parts.push({
          type: 'text',
          content: pendingAssistantResponse,
        })
        emit('message_complete', { message })

        pendingAssistantResponse = ''
        message = {
          id: '',
          role: 'assistant',
          timestamp: 0,
          parts: [],
        }
        currentMode = 'listening'
        if (muteMicWhileSpeaking) {
          turnComplete = true
          unmuteWhenDone()
        }
        emit('mode_change', { mode: 'listening' })
        break
      case 'setup_complete':
        emit('status_change', { status: 'connected' })
        if (muteMicWhileSpeaking) {
          turnComplete = true
          unmuteWhenDone()
        }
        break
      case 'error':
        emit('error', {
          error: new Error(response.data),
        })
        break
      case 'thought':
      case 'session_resumption_update':
        // Handled internally by GeminiLiveClient; not surfaced to the client.
        break
    }
  }

  await client.connect()

  const audioStreamer = new AudioStreamer(client)
  const audioPlayer = new AudioPlayer()
  if (muteMicWhileSpeaking) audioPlayer.onDrained = unmuteWhenDone
  try {
    await audioPlayer.init()
    await audioStreamer.start()
  } catch (error) {
    // Tear down the socket + audio graph if mic/worklet setup fails (e.g. the
    // user denied microphone access) rather than leaking an open connection.
    audioStreamer.stop()
    audioPlayer.destroy()
    client.disconnect()
    throw error
  }

  const connection: RealtimeConnection = {
    async disconnect() {
      audioStreamer.stop()
      audioPlayer.destroy()
      client.disconnect()
      currentMode = 'idle'
      emit('status_change', { status: 'idle' })
    },

    async startAudioCapture() {
      // Audio capture is established during connection setup
      audioStreamer.startAudioCapture()
      currentMode = 'listening'
      emit('mode_change', { mode: 'listening' })
    },

    stopAudioCapture() {
      audioStreamer.stopAudioCapture()
      currentMode = 'idle'
      emit('mode_change', { mode: 'idle' })
    },

    sendText(text: string) {
      client.sendTextMessage(text)
      currentMode = 'thinking'
      emit('mode_change', { mode: 'thinking' })
    },

    sendImage(imageData: string, mimeType: string) {
      client.sendImageMessage(imageData, mimeType)
      currentMode = 'thinking'
      emit('mode_change', { mode: 'thinking' })
    },

    sendToolResult(callId: string, result: string) {
      client.sendToolResponse([
        {
          id: callId,
          response: {
            result,
          },
        },
      ])
    },

    updateSession(config) {
      client.updateSession(config).catch((error) => emit('error', { error }))
      emit('status_change', { status: 'reconnecting' })
    },

    updateToken(newToken) {
      client.updateToken(newToken)
      emit('status_change', { status: 'reconnecting' })
    },

    interrupt() {
      audioPlayer.interrupt()
      if (muteMicWhileSpeaking) unmuteNow()
      currentMode = 'listening'
      emit('mode_change', { mode: 'listening' })
      emit('interrupted', { messageId: currentMessageId ?? undefined })
    },
    on: realtimeEventEmitterOn,
    getAudioVisualization(): AudioVisualization {
      return {
        get inputLevel() {
          return audioStreamer.inputLevel
        },

        get outputLevel() {
          return audioPlayer.outputLevel
        },

        getInputFrequencyData() {
          return audioStreamer.inputFrequencyData
        },

        getOutputFrequencyData() {
          return audioPlayer.outputFrequencyData
        },

        getInputTimeDomainData() {
          return audioStreamer.inputTimeDomainData
        },

        getOutputTimeDomainData() {
          return audioPlayer.outputTimeDomainData
        },

        get inputSampleRate() {
          return audioStreamer.inputSampleRate
        },

        get outputSampleRate() {
          return audioPlayer.outputSampleRate
        },
      }
    },
  }

  return connection
}
