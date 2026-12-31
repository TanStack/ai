import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { createRealtimeEventEmitter, toolDefinition } from '@tanstack/ai'
import { useRealtimeChat } from '@tanstack/ai-react'
import type {
  AudioVisualization,
  RealtimeRelayAdapter,
  RealtimeSessionAnswer,
  RealtimeSessionRequest,
} from '@tanstack/ai'

const silence: AudioVisualization = {
  inputLevel: 0,
  outputLevel: 0,
  getInputFrequencyData: () => new Uint8Array(0),
  getOutputFrequencyData: () => new Uint8Array(0),
  getInputTimeDomainData: () => new Uint8Array(0),
  getOutputTimeDomainData: () => new Uint8Array(0),
  inputSampleRate: 0,
  outputSampleRate: 0,
}

/** A client tool that returns nothing. */
const openMenu = toolDefinition({
  name: 'openMenu',
  description: 'Open the menu',
}).client(() => {})

/**
 * A relay adapter with no WebRTC and no microphone. It sends a fixed offer
 * through `createSession` and counts the `updateSession` calls on the
 * connection that it returns. `sendText` makes the model call `openMenu`, and
 * `onToolResult` gets the result as the JSON that a provider would receive.
 */
function fakeRelayAdapter(
  onUpdateSession: () => void,
  onToolResult: (json: string) => void,
) {
  return {
    provider: 'e2e-relay',
    kind: 'relay',
    async connect(createSession) {
      await createSession({ sdp: 'v=0 offer-e2e' })
      const emitter = createRealtimeEventEmitter()
      return {
        disconnect: async () => {},
        startAudioCapture: async () => {},
        stopAudioCapture: () => {},
        sendText: () =>
          emitter.emit('tool_call', {
            toolCallId: 'call-1',
            toolName: 'openMenu',
            input: {},
          }),
        sendImage: () => {},
        sendToolResult: (callId, output) =>
          onToolResult(JSON.stringify({ callId, output })),
        updateSession: onUpdateSession,
        interrupt: () => {},
        on: emitter.on,
        getAudioVisualization: () => silence,
      }
    },
  } satisfies RealtimeRelayAdapter
}

async function postLiveSession(request: RealtimeSessionRequest) {
  const response = await fetch('/api/live-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })
  if (!response.ok) throw new Error(`live-session ${response.status}`)
  const answer: RealtimeSessionAnswer = await response.json()
  return answer
}

function RealtimeRelayPage() {
  const [hydrated, setHydrated] = useState(false)
  const [sessionId, setSessionId] = useState('')
  const [updateSessionCalls, setUpdateSessionCalls] = useState(0)
  const [toolResult, setToolResult] = useState('')
  const [adapter] = useState(() =>
    fakeRelayAdapter(
      () => setUpdateSessionCalls((count) => count + 1),
      setToolResult,
    ),
  )
  const { status, connect, sendText } = useRealtimeChat({
    adapter,
    createSession: async (request) => {
      const answer = await postLiveSession(request)
      setSessionId(answer.sessionId)
      return answer
    },
    autoCapture: false,
    instructions: 'client',
    tools: [openMenu],
  })

  useEffect(() => {
    setHydrated(true)
  }, [])

  return (
    <div>
      <div data-testid="status">{status}</div>
      <div data-testid="session-id">{sessionId}</div>
      <div data-testid="update-session-calls">{updateSessionCalls}</div>
      <div data-testid="tool-result">{toolResult}</div>
      <button
        data-testid="connect-button"
        type="button"
        disabled={!hydrated}
        onClick={() => void connect()}
      >
        Connect
      </button>
      <button
        data-testid="send-text-button"
        type="button"
        onClick={() => sendText('Open the menu')}
      >
        Send
      </button>
    </div>
  )
}

export const Route = createFileRoute('/realtime-relay')({
  component: RealtimeRelayPage,
})
