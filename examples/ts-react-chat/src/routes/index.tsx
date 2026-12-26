import { Link, createFileRoute } from '@tanstack/react-router'
import {
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  Braces,
  Images,
  Layers,
  Plug,
  Wrench,
} from 'lucide-react'

export const Route = createFileRoute('/')({ component: Home })

const demos = [
  [
    '/media',
    Images,
    'Media',
    'Generate images and videos, or explore 3D worlds.',
    'text-fuchsia-300',
  ],
  [
    '/realtime',
    AudioLines,
    'Realtime voice',
    'Talk to an assistant through your microphone.',
    'text-teal-300',
  ],
  [
    '/generations/structured-output',
    Braces,
    'Structured output',
    'Turn a prompt into data that fits a schema.',
    'text-sky-300',
  ],
  [
    '/typesafe-tools',
    Wrench,
    'Type-safe tools',
    'See a chat call tools in the browser.',
    'text-amber-300',
  ],
  [
    '/mcp-apps',
    Plug,
    'MCP apps',
    'Interact with apps inside a conversation.',
    'text-lime-300',
  ],
  [
    '/app-studio',
    Layers,
    'App Studio',
    'Build and preview an app in a sandbox.',
    'text-violet-300',
  ],
] as const

function Home() {
  return (
    <main className="min-h-[calc(100dvh-72px)] bg-gray-950 text-white px-5 py-10 sm:py-16">
      <div className="max-w-5xl mx-auto">
        <section className="relative overflow-hidden rounded-3xl border border-orange-300/20 bg-linear-to-br from-orange-950 via-stone-900 to-gray-900 p-7 sm:p-12">
          <svg
            viewBox="0 0 420 320"
            aria-hidden="true"
            className="absolute right-0 inset-y-0 h-full hidden md:block"
            fill="none"
            stroke="url(#sun)"
          >
            <defs>
              <linearGradient id="sun" x2="0" y2="1">
                <stop stopColor="#fcd34d" />
                <stop offset="1" stopColor="#f43f5e" />
              </linearGradient>
            </defs>
            {Array.from({ length: 24 }, (_, i) => (
              <rect
                key={i}
                x="118"
                y="34"
                width="245"
                height="245"
                rx="76"
                transform={`rotate(${i * 3} 240 158) translate(${i * 2} ${i * 2})`}
              />
            ))}
          </svg>
          <div className="relative max-w-sm">
            <p className="text-orange-300 font-semibold tracking-widest uppercase text-xs">
              React playground
            </p>
            <h1 className="mt-4 text-4xl sm:text-5xl font-bold tracking-tight">
              TanStack AI
            </h1>
            <p className="mt-4 text-stone-300 leading-relaxed">
              Try a guitar shopping assistant. Switch models, call tools, and
              watch the response stream in.
            </p>
            <Link
              to="/chat"
              className="mt-7 inline-flex items-center gap-3 rounded-xl bg-orange-400 hover:bg-orange-300 text-gray-950 px-5 py-3 font-semibold"
            >
              Start chatting <ArrowRight size={18} />
            </Link>
          </div>
        </section>
        <h2 className="mt-10 mb-4 text-xl font-semibold">Explore demos</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {demos.map(([to, Icon, title, description, color]) => (
            <Link
              key={to}
              to={to}
              className="group rounded-2xl border border-white/10 bg-gray-900 p-5 hover:border-white/30"
            >
              <ArrowUpRight
                className="float-right text-gray-500 group-hover:text-white"
                size={18}
              />
              <Icon className={color} />
              <h3 className="mt-4 font-semibold">{title}</h3>
              <p className="mt-1 text-sm leading-6 text-gray-400">
                {description}
              </p>
            </Link>
          ))}
        </div>
      </div>
    </main>
  )
}
