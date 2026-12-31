import { createFileRoute, Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { createMCPClient } from '@tanstack/ai-mcp'
import type { MCPClient } from '@tanstack/ai-mcp'

export const Route = createFileRoute('/live')({ component: LiveDesk })

const labels = {
  tools: 'Guide search',
  resources: 'Kyoto guide',
  prompts: 'Day planner',
}
const lists = ['tools', 'resources', 'prompts'] as const
type List = (typeof lists)[number]
type Catalog = Record<List, string | undefined>
const question = 'When does Maple Garden open?'

function useDesk(user: string) {
  const [client, setClient] = useState<MCPClient>()
  const [catalog, setCatalog] = useState<Catalog>()
  const [lastChange, setLastChange] = useState<List>()
  const [error, setError] = useState('')

  useEffect(() => {
    let closed = false
    let connection: MCPClient | undefined
    function report(reason: unknown) {
      if (!closed)
        setError(reason instanceof Error ? reason.message : 'Connection failed')
    }
    // Serialize refreshes so an older list can never overwrite a newer one.
    let ready: Promise<void>
    function refresh(list: List) {
      ready = ready
        .then(async () => {
          if (!connection || closed) return
          const [entry] = await connection[list]()
          if (closed) return
          setCatalog(
            (current) => current && { ...current, [list]: entry?.name },
          )
          setLastChange(list)
        })
        .catch(report)
    }
    async function connect() {
      const mcp = await createMCPClient({
        transport: {
          type: 'http',
          url: new URL('/api/live', location.origin).href,
          headers: { 'x-demo-user': user },
        },
        onToolListChanged: () => refresh('tools'),
        onResourceListChanged: () => refresh('resources'),
        onPromptListChanged: () => refresh('prompts'),
      })
      if (closed) return mcp.close()
      connection = mcp
      const [tools, resources, prompts] = await Promise.all([
        mcp.tools(),
        mcp.resources(),
        mcp.prompts(),
      ])
      if (closed) return
      setCatalog({
        tools: tools[0]?.name,
        resources: resources[0]?.name,
        prompts: prompts[0]?.name,
      })
      setClient(mcp)
    }
    ready = connect().catch(report)
    return () => {
      closed = true
      void connection?.close()
    }
  }, [user])
  return { user, client, catalog, lastChange, error }
}

function Traveler({ desk }: { desk: ReturnType<typeof useDesk> }) {
  const { user, client, catalog, lastChange, error } = desk
  const [answers, setAnswers] = useState<Array<string>>([])
  const [busy, setBusy] = useState(false)
  async function ask() {
    if (!client) return
    setBusy(true)
    let answer = 'I need guide search to look that up.'
    try {
      if (catalog?.tools) {
        const result = await client.callTool(catalog.tools, {
          place: 'Maple Garden',
        })
        const first = result.content[0]
        if (first?.type === 'text') answer = first.text
      }
    } catch {
      answer = 'The tool call failed. Try again.'
    } finally {
      setAnswers((previous) => [...previous.slice(-1), answer])
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col rounded-2xl border border-white/10 bg-[#1c1c1c] p-6">
      <header className="flex items-center gap-3">
        <span
          className={`grid size-10 place-items-center rounded-full text-lg font-bold ${user === 'Alice' ? 'bg-orange-200 text-orange-950' : 'bg-sky-200 text-sky-950'}`}
        >
          {user[0]}
        </span>
        <h2 className="text-xl font-bold">{user}</h2>
        <span className="ml-auto text-sm text-emerald-300">
          {client ? '● Connected' : 'Connecting…'}
        </span>
      </header>
      {error && <p role="alert">{error}</p>}
      <dl
        className="my-5 divide-y divide-white/10 border-y border-white/10"
        aria-live="polite"
      >
        {lists.map((list) => (
          <div key={list} className="flex items-center justify-between py-4">
            <dt className="text-stone-400 capitalize">{list}</dt>
            <dd
              className={
                catalog?.[list]
                  ? 'font-mono text-sm text-orange-200'
                  : 'text-stone-400'
              }
            >
              {catalog?.[list] ?? 'None'}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mb-6 text-sm text-stone-400" aria-live="polite">
        {lastChange ? (
          <>
            Refreshed{' '}
            <code className="text-emerald-300">{lastChange}/list</code>
          </>
        ) : (
          'No updates yet'
        )}
      </div>
      <div className="mt-auto">
        <p className="mb-3 font-medium">{question}</p>
        <div className="space-y-2" aria-live="polite">
          {answers.map((answer, index) => (
            <p
              key={index}
              className={`rounded-xl p-3 text-sm ${index === answers.length - 1 ? 'bg-white/10 text-white' : 'bg-white/5 text-stone-400'}`}
            >
              {answer}
            </p>
          ))}
        </div>
        <button
          type="button"
          disabled={!client || busy}
          onClick={ask}
          className="mt-3 w-full cursor-pointer rounded-xl border border-white/20 px-4 py-3 font-semibold hover:bg-white/10 disabled:opacity-50"
        >
          {answers.length ? 'Ask again' : 'Ask the travel desk'}
        </button>
      </div>
    </section>
  )
}

function LiveDesk() {
  const alice = useDesk('Alice')
  const bob = useDesk('Bob')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  async function toggle(list: List) {
    setPending(true)
    setError('')
    try {
      const response = await fetch('/api/live', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ list, enabled: !alice.catalog?.[list] }),
      })
      if (!response.ok) throw new Error('Update failed')
      // The MCP notification updates the page. The PATCH returns no lists.
    } catch {
      setError('Could not publish the change.')
    } finally {
      setPending(false)
    }
  }
  return (
    <main className="min-h-screen bg-[#111] px-5 py-10 text-white">
      <div className="mx-auto max-w-6xl">
        <Link to="/" className="text-sm font-semibold text-[#edaa8d]">
          ← Travel desk
        </Link>
        <h1 className="mt-5 text-4xl font-bold tracking-tight">
          Live MCP lists
        </h1>
        <p className="mt-2 mb-7 text-stone-400">
          Ask the travel desk as Alice. Turn on Guide search and ask again.
        </p>
        <div className="grid gap-4 lg:min-h-[540px] lg:grid-cols-3">
          <section className="rounded-2xl border border-white/10 bg-[#1c1c1c] p-6">
            <h2 className="mb-5 flex h-10 items-center text-xl font-bold">
              MCP server
            </h2>
            <p className="text-sm font-medium text-stone-400">
              Access for Alice
            </p>
            {lists.map((list) => {
              const on = Boolean(alice.catalog?.[list])
              return (
                <button
                  key={list}
                  type="button"
                  role="switch"
                  aria-checked={on}
                  disabled={pending || !alice.client || !bob.client}
                  onClick={() => toggle(list)}
                  className="flex w-full cursor-pointer items-center justify-between border-b border-white/10 py-5 text-left hover:text-orange-200 disabled:opacity-60"
                >
                  <span>
                    {labels[list]}
                    <span className="mt-1 block font-mono text-xs text-stone-400">
                      {list}
                    </span>
                  </span>
                  <span
                    className={`flex w-12 rounded-full p-1 ${on ? 'justify-end bg-[#e06e49]' : 'bg-stone-600'}`}
                  >
                    <span className="size-5 rounded-full bg-white" />
                  </span>
                </button>
              )
            })}
            {error && <p role="alert">{error}</p>}
            <p className="mt-5 text-sm leading-relaxed text-stone-400">
              Each switch publishes one list change. Both clients stay
              connected.
            </p>
          </section>
          <Traveler desk={alice} />
          <Traveler desk={bob} />
        </div>
        <p className="mt-5 text-sm text-stone-400">
          This demo uses two sample accounts and a preset question. It runs
          without a model key.
        </p>
      </div>
    </main>
  )
}
