import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { RealtimeClient } from '@tanstack/ai-client'
import type { RealtimeSessionConfig } from '@tanstack/ai'
import type {
  UseRealtimeChatOptions,
  UseRealtimeChatReturn,
} from './realtime-types'

// Empty frequency data for when client is not connected (lazy for tree-shaking)
let emptyFrequencyData: Uint8Array | undefined
let emptyTimeDomainData: Uint8Array | undefined

function getEmptyFrequencyData(): Uint8Array {
  emptyFrequencyData ??= new Uint8Array(128)
  return emptyFrequencyData
}

function getEmptyTimeDomainData(): Uint8Array {
  emptyTimeDomainData ??= new Uint8Array(128).fill(128)
  return emptyTimeDomainData
}

/**
 * React hook for realtime voice conversations.
 *
 * Provides a simple interface for voice-to-voice AI interactions
 * with support for multiple providers (OpenAI, ElevenLabs, etc.).
 *
 * @param options - Configuration options including adapter and callbacks
 * @returns Hook return value with state and control methods
 *
 * @example
 * ```typescript
 * import { useRealtimeChat } from '@tanstack/ai-react'
 * import { openaiRealtime } from '@tanstack/ai-openai'
 *
 * function VoiceChat() {
 *   const {
 *     status,
 *     mode,
 *     messages,
 *     connect,
 *     disconnect,
 *     inputLevel,
 *     outputLevel,
 *   } = useRealtimeChat({
 *     getToken: () => fetch('/api/realtime-token').then(r => r.json()),
 *     adapter: openaiRealtime(),
 *   })
 *
 *   return (
 *     <div>
 *       <p>Status: {status}</p>
 *       <p>Mode: {mode}</p>
 *       <button onClick={status === 'idle' ? connect : disconnect}>
 *         {status === 'idle' ? 'Start' : 'Stop'}
 *       </button>
 *     </div>
 *   )
 * }
 * ```
 */
export function useRealtimeChat(
  options: UseRealtimeChatOptions,
): UseRealtimeChatReturn {
  const [inputLevel, setInputLevel] = useState(0)
  const [outputLevel, setOutputLevel] = useState(0)

  // Refs
  const clientRef = useRef<RealtimeClient | null>(null)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const animationFrameRef = useRef<number | null>(null)
  const trackLevelsRef = useRef(false)

  // Create client instance - use ref to ensure we reuse the same instance
  // This handles React StrictMode double-rendering
  if (!clientRef.current) {
    // Each optional source field is spread conditionally because the
    // `RealtimeClientOptions` target declares strict optionals
    // (`field?: T`) and `exactOptionalPropertyTypes` rejects passing
    // `undefined` for absent values.
    const initial = optionsRef.current
    clientRef.current = new RealtimeClient({
      // A relay adapter takes `createSession`. A token adapter takes `getToken`.
      ...(initial.createSession
        ? { adapter: initial.adapter, createSession: initial.createSession }
        : { adapter: initial.adapter, getToken: initial.getToken }),
      ...(initial.tools !== undefined && { tools: initial.tools }),
      ...(initial.instructions !== undefined && {
        instructions: initial.instructions,
      }),
      ...(initial.voice !== undefined && { voice: initial.voice }),
      ...(initial.autoPlayback !== undefined && {
        autoPlayback: initial.autoPlayback,
      }),
      ...(initial.autoCapture !== undefined && {
        autoCapture: initial.autoCapture,
      }),
      ...(initial.vadMode !== undefined && { vadMode: initial.vadMode }),
      ...(initial.outputModalities !== undefined && {
        outputModalities: initial.outputModalities,
      }),
      ...(initial.temperature !== undefined && {
        temperature: initial.temperature,
      }),
      ...(initial.maxOutputTokens !== undefined && {
        maxOutputTokens: initial.maxOutputTokens,
      }),
      ...(initial.semanticEagerness !== undefined && {
        semanticEagerness: initial.semanticEagerness,
      }),
      onModeChange: (newMode) => {
        optionsRef.current.onModeChange?.(newMode)
      },
      onMessage: (message) => {
        optionsRef.current.onMessage?.(message)
      },
      onUsage(usage) {
        optionsRef.current.onUsage?.(usage)
      },
      onGoAway(timeLeft) {
        optionsRef.current.onGoAway?.(timeLeft)
      },
      onError: (err) => {
        optionsRef.current.onError?.(err)
      },
      onConnect: () => {
        optionsRef.current.onConnect?.()
      },
      onDisconnect: () => {
        optionsRef.current.onDisconnect?.()
      },
      onInterrupted: () => {
        optionsRef.current.onInterrupted?.()
      },
    })
  }

  const client = clientRef.current
  const snapshot = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  )

  // Lazy ~30fps quantized audio level loop: active only when the consumer
  // reads `inputLevel` or `outputLevel` while connected.
  const ensureLevelsLoopRef = useRef<() => void>(() => {})

  useEffect(() => {
    let lastTick = 0
    const startLoop = () => {
      if (animationFrameRef.current !== null) return
      const updateLevels = (now: number) => {
        if (now - lastTick >= 32 && clientRef.current?.audio) {
          lastTick = now
          setInputLevel(
            Math.round(clientRef.current.audio.inputLevel * 100) / 100,
          )
          setOutputLevel(
            Math.round(clientRef.current.audio.outputLevel * 100) / 100,
          )
        }
        animationFrameRef.current = requestAnimationFrame(updateLevels)
      }
      animationFrameRef.current = requestAnimationFrame(updateLevels)
    }

    ensureLevelsLoopRef.current = () => {
      if (snapshot.status === 'connected' && trackLevelsRef.current) {
        startLoop()
      }
    }

    if (snapshot.status === 'connected') {
      if (trackLevelsRef.current) {
        startLoop()
      }
    } else if (trackLevelsRef.current) {
      setInputLevel(0)
      setOutputLevel(0)
    }

    return () => {
      if (animationFrameRef.current !== null) {
        cancelAnimationFrame(animationFrameRef.current)
        animationFrameRef.current = null
      }
    }
  }, [snapshot.status])

  useEffect(() => {
    ensureLevelsLoopRef.current()
  })

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clientRef.current?.destroy()
    }
  }, [])

  // Connection methods
  const connect = useCallback(async () => {
    await client.connect()
  }, [client])

  const disconnect = useCallback(async () => {
    await client.disconnect()
  }, [client])

  // Voice control methods
  const startListening = useCallback(() => {
    client.startListening()
  }, [client])

  const stopListening = useCallback(() => {
    client.stopListening()
  }, [client])

  const interrupt = useCallback(() => {
    client.interrupt()
  }, [client])

  // Text input
  const sendText = useCallback(
    (text: string) => {
      client.sendText(text)
    },
    [client],
  )

  // Image input
  const sendImage = useCallback(
    (imageData: string, mimeType: string) => {
      client.sendImage(imageData, mimeType)
    },
    [client],
  )

  // Audio visualization
  const getInputFrequencyData = useCallback(() => {
    return (
      clientRef.current?.audio?.getInputFrequencyData() ??
      getEmptyFrequencyData()
    )
  }, [])

  const getOutputFrequencyData = useCallback(() => {
    return (
      clientRef.current?.audio?.getOutputFrequencyData() ??
      getEmptyFrequencyData()
    )
  }, [])

  const getInputTimeDomainData = useCallback(() => {
    return (
      clientRef.current?.audio?.getInputTimeDomainData() ??
      getEmptyTimeDomainData()
    )
  }, [])

  const getOutputTimeDomainData = useCallback(() => {
    return (
      clientRef.current?.audio?.getOutputTimeDomainData() ??
      getEmptyTimeDomainData()
    )
  }, [])

  const updateSession = useCallback((config: RealtimeSessionConfig) => {
    clientRef.current?.updateSession(config)
  }, [])

  const result: UseRealtimeChatReturn = {
    // Connection state
    status: snapshot.status,
    error: snapshot.error,
    connect,
    disconnect,

    // Conversation state
    mode: snapshot.mode,
    messages: snapshot.messages,
    pendingUserTranscript: snapshot.pendingUserTranscript,
    pendingAssistantTranscript: snapshot.pendingAssistantTranscript,

    // Voice control
    startListening,
    stopListening,
    interrupt,

    // Text input
    sendText,

    // Image input
    sendImage,

    // Audio visualization
    inputLevel: 0,
    outputLevel: 0,
    getInputFrequencyData,
    getOutputFrequencyData,
    getInputTimeDomainData,
    getOutputTimeDomainData,

    // Session control
    updateSession,
  }
  Object.defineProperty(result, 'inputLevel', {
    enumerable: true,
    configurable: true,
    get() {
      trackLevelsRef.current = true
      return inputLevel
    },
  })
  Object.defineProperty(result, 'outputLevel', {
    enumerable: true,
    configurable: true,
    get() {
      trackLevelsRef.current = true
      return outputLevel
    },
  })
  return result
}
