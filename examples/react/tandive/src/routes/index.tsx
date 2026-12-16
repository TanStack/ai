import { useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import { z } from 'zod'
import { Commands } from '../commands'

export const Route = createFileRoute('/')({
  component: import.meta.env.MODE === 'agent' ? Commands : TanDive,
})

const frame = z.object({
  token: z.uuid(),
  label: z.string(),
  image: z.string(),
  ms: z.number(),
  calls: z.number(),
})

function useDraft() {
  const active = useRef<string | undefined>(undefined)
  const [text, setText] = useState(
    'Hello from TanDive! My agent just wrote its first draft.',
  )
  const [mode, setMode] = useState('local')
  const [frames, setFrames] = useState<Array<z.infer<typeof frame>>>([])
  const [selected, setSelected] = useState<number>()
  const [stopped, setStopped] = useState(false)
  const { sendMessage, isLoading, error, stop, clear } = useChat({
    threadId: 'tandive',
    connection: fetchServerSentEvents('/api/chat'),
    onCustomEvent(name, data) {
      if (name === 'frame') {
        const next = frame.parse(data)
        if (next.token !== active.current) return
        setFrames((previous) => [...previous, next])
      }
    },
  })
  const latest = frames.at(-1)
  const shown = selected === undefined ? latest : frames[selected]
  function run() {
    clear()
    const token = crypto.randomUUID()
    active.current = token
    setFrames([])
    setSelected(undefined)
    setStopped(false)
    void sendMessage('Save this draft', { body: { text, mode, token } })
  }
  function cancel() {
    active.current = undefined
    setStopped(true)
    stop()
  }
  const status = stopped
    ? 'Stopped'
    : error
      ? 'Failed'
      : isLoading
        ? 'Running'
        : (latest?.label ?? 'Ready')
  return {
    text,
    setText,
    mode,
    setMode,
    frames,
    shown,
    latest,
    setSelected,
    isLoading,
    status,
    run,
    cancel,
    error,
  }
}

function TanDive() {
  const {
    text,
    setText,
    mode,
    setMode,
    frames,
    shown,
    latest,
    setSelected,
    isLoading,
    status,
    run,
    cancel,
    error,
  } = useDraft()
  return (
    <main>
      <header>
        <span className="mark" aria-hidden="true">
          ↘
        </span>{' '}
        TanDive
        <small>TanStack AI</small>
      </header>
      <h1>Watch an agent write a draft.</h1>
      <p>
        Run two actions in a temporary Chromium page. Nothing gets published.
      </p>
      <div className="workspace">
        <section>
          <h2>Draft text</h2>
          <textarea
            aria-label="Draft text"
            value={text}
            maxLength={280}
            disabled={isLoading}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="modes">
            {['local', 'ai'].map((id) => (
              <button
                key={id}
                aria-pressed={mode === id}
                disabled={isLoading}
                onClick={() => setMode(id)}
              >
                {id === 'local' ? 'Local' : 'AI planner'}
              </button>
            ))}
          </div>
          <p>
            {mode === 'local'
              ? 'A fixed plan runs without a key.'
              : 'Sends the draft and control labels to the configured model.'}
          </p>
          {isLoading ? (
            <button className="primary" onClick={cancel}>
              Stop
            </button>
          ) : (
            <button className="primary" disabled={!text.trim()} onClick={run}>
              Run task ↗
            </button>
          )}
          {error && <p role="alert">{error.message}</p>}
        </section>
        <section className="preview">
          <h2>
            Browser preview <small aria-live="polite">{status}</small>
          </h2>
          <div className="screen">
            {shown ? (
              <img
                alt={shown.label}
                src={'data:image/png;base64,' + shown.image}
              />
            ) : (
              <span>
                {isLoading
                  ? 'Opening Chromium…'
                  : 'Run a task to see the editor.'}
              </span>
            )}
          </div>
          <div className="steps">
            {frames.map((item, index) => (
              <button
                key={item.label}
                aria-pressed={shown === item}
                onClick={() => setSelected(index)}
              >
                {item.label} <small>{item.ms} ms</small>
              </button>
            ))}
          </div>
          {latest && (
            <p>
              {latest.calls} model {latest.calls === 1 ? 'call' : 'calls'}.
              Select a step to inspect its screenshot.
            </p>
          )}
        </section>
      </div>
    </main>
  )
}
