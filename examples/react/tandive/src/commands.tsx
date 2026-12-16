import { useEffect, useRef, useState } from 'react'

const examples = {
  desktop:
    'In the front window, list the available buttons without pressing any.',
  browser:
    'Open https://tanstack.com/ai and find the computer use guide. Summarize the first example.',
}

export function Commands() {
  const [token, setToken] = useState('')
  const [target, setTarget] = useState<keyof typeof examples>('browser')
  const [task, setTask] = useState('')
  const [result, setResult] = useState('')
  const [running, setRunning] = useState(false)
  const active = useRef<AbortController | null>(null)

  useEffect(() => {
    if (location.hash) {
      setToken(location.hash.slice(1))
      history.replaceState(history.state, '', location.pathname)
    }
    return () => active.current?.abort()
  }, [])

  async function run() {
    if (!task.trim() || active.current) return
    const controller = new AbortController()
    active.current = controller
    setRunning(true)
    setResult(
      target === 'desktop'
        ? 'Switch to your app within 3 seconds. Watch the desktop as TanDive works.'
        : 'Watch the Chromium window as TanDive works.',
    )
    try {
      const response = await fetch('/api/command', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ target, task }),
        signal: controller.signal,
      })
      setResult(await response.text())
    } catch {
      setResult(
        controller.signal.aborted
          ? 'Stopped. Check the screen for partial changes.'
          : 'Connection lost. Check the screen before you retry.',
      )
    } finally {
      active.current = null
      setRunning(false)
    }
  }

  return (
    <main className="commands">
      <header>
        <span className="mark" aria-hidden="true">
          ↘
        </span>{' '}
        TanDive
        <small>Local session</small>
      </header>
      <h1>What should TanDive do?</h1>
      {!token ? (
        <p>
          Open the private link printed by{' '}
          <code>pnpm --filter tandive web</code> in your terminal.
        </p>
      ) : (
        <>
          <section>
            <div className="modes" role="group" aria-label="Control target">
              <button
                disabled={running}
                aria-pressed={target === 'browser'}
                onClick={() => setTarget('browser')}
              >
                Browser
              </button>
              <button
                disabled={running}
                aria-pressed={target === 'desktop'}
                onClick={() => setTarget('desktop')}
              >
                Desktop
              </button>
            </div>
            <p>
              {target === 'desktop'
                ? 'Uses your real mouse, keyboard and signed-in apps. Switch windows after you press Run.'
                : 'Uses a separate Chromium window. The page stays open between tasks.'}
            </p>
            <textarea
              aria-label="Task"
              maxLength={4096}
              value={task}
              disabled={running}
              placeholder={examples[target]}
              onChange={(event) => setTask(event.target.value)}
            />
            <button
              disabled={running}
              onClick={() => setTask(examples[target])}
            >
              Use example
            </button>
            {running ? (
              <button
                className="primary"
                onClick={() => active.current?.abort()}
              >
                Stop
              </button>
            ) : (
              <button className="primary" onClick={run} disabled={!task.trim()}>
                Run on {target} ↗
              </button>
            )}
          </section>
          <p className="output" role="status">
            {result ||
              'Watch each task. Screenshots and control labels can go to the model.'}
          </p>
        </>
      )}
    </main>
  )
}
