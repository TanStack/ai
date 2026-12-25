import { Link } from '@tanstack/react-router'
import { useRef } from 'react'
import { Menu, X } from 'lucide-react'

const main = [
  ['/', 'Home'],
  ['/chat', 'Chat'],
  ['/media', 'Media'],
] as const
const groups = {
  'Text and data': [
    ['/generations/summarize', 'Summarize'],
    ['/generations/structured-output', 'Structured output'],
    ['/generations/structured-chat', 'Structured chat'],
    ['/generations/openrouter-combined', 'OpenRouter'],
    ['/repo-report', 'Repo report'],
  ],
  'Tools and agents': [
    ['/example/guitars', 'Guitars'],
    ['/typesafe-tools', 'Type-safe tools'],
    ['/example/runtime-context', 'Runtime context'],
    ['/interrupts', 'Interrupts'],
    ['/generic-interrupts', 'Generic interrupts'],
    ['/subagent-brief', 'Subagents'],
    ['/mcp-demo', 'MCP'],
    ['/mcp-apps', 'MCP apps'],
    ['/sandboxes', 'Sandboxes'],
    ['/sandboxes-durable', 'Durable sandboxes'],
    ['/app-studio', 'App Studio'],
  ],
  'Connections and state': [
    ['/realtime', 'Realtime'],
    ['/websocket-chat', 'WebSocket chat'],
    ['/threads', 'Threads'],
    ['/queueing', 'Queueing'],
    ['/compaction', 'Compaction'],
    ['/resumable', 'Resumable chat'],
    ['/persistent-chat', 'Persistent chat'],
    ['/durable-persistence', 'Durable persistence'],
    ['/generations/persistent-generation', 'Persistent generation'],
    ['/generation-hooks', 'Generation hooks'],
    ['/capability-demo', 'Capabilities'],
  ],
} as const

export default function Header() {
  const menu = useRef<HTMLDialogElement>(null)
  return (
    <>
      <header className="flex h-18 items-center gap-3 bg-gray-950 px-4 text-white border-b border-white/10">
        <button
          onClick={() => menu.current?.showModal()}
          className="p-2 hover:bg-gray-800 rounded-lg"
          aria-label="Open menu"
        >
          <Menu />
        </button>
        <Link to="/">
          <img
            src="/tanstack-word-logo-white.svg"
            alt="TanStack AI home"
            className="h-8 max-w-32"
          />
        </Link>
        <nav className="ml-auto flex text-sm">
          {main.slice(1).map(([to, label]) => (
            <Link
              key={to}
              to={to}
              className="rounded-lg px-3 py-2 hover:bg-gray-800"
              activeProps={{ className: 'bg-gray-800 text-orange-300' }}
            >
              {label}
            </Link>
          ))}
        </nav>
      </header>
      <dialog
        ref={menu}
        aria-label="Navigation"
        className="m-0 h-dvh max-h-none w-80 bg-gray-900 text-white p-4 backdrop:bg-black/60"
        onClick={(event) => {
          if (
            event.target === menu.current &&
            event.clientX > event.currentTarget.offsetWidth
          )
            menu.current.close()
        }}
      >
        <div className="flex justify-between items-center pl-3 mb-4 font-semibold">
          Explore demos
          <button
            aria-label="Close menu"
            className="p-2"
            onClick={() => menu.current?.close()}
          >
            <X />
          </button>
        </div>
        <nav
          onClick={(e) => {
            if (e.target instanceof HTMLAnchorElement) menu.current?.close()
          }}
          className="[&_a]:block [&_a]:p-3 [&_a]:rounded-lg [&_a:hover]:bg-gray-800 [&_a.active]:text-orange-300"
        >
          {main.map(([to, label]) => (
            <Link key={to} activeOptions={{ exact: true }} to={to}>
              {label}
            </Link>
          ))}
          {Object.entries(groups).map(([group, links]) => (
            <details key={group} className="border-t border-white/10">
              <summary className="cursor-pointer p-3">{group}</summary>
              <div className="pl-4 text-sm text-gray-300">
                {links.map(([to, label]) => (
                  <Link key={to} to={to}>
                    {label}
                  </Link>
                ))}
              </div>
            </details>
          ))}
        </nav>
      </dialog>
    </>
  )
}
