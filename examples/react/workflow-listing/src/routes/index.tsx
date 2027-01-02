import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'

type Phase = 'idle' | 'draft' | 'approval' | 'signal' | 'done'

type StreamEvent = {
  type?: string
  runId?: string
  delta?: string
  name?: string
  value?: unknown
  result?: unknown
  message?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toStreamEvent(value: unknown): StreamEvent | undefined {
  if (!isRecord(value)) return
  return {
    type: typeof value.type === 'string' ? value.type : undefined,
    runId: typeof value.runId === 'string' ? value.runId : undefined,
    delta: typeof value.delta === 'string' ? value.delta : undefined,
    name: typeof value.name === 'string' ? value.name : undefined,
    value: value.value,
    result: value.result,
    message: typeof value.message === 'string' ? value.message : undefined,
  }
}

function approvalIdFrom(value: unknown) {
  if (!isRecord(value) || typeof value.approvalId !== 'string') return
  return value.approvalId
}

async function readSse(
  response: Response,
  onEvent: (event: StreamEvent) => void,
) {
  const body = response.body
  if (!body) throw new Error('Empty response')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const blocks = buffer.split('\n\n')
    buffer = blocks.pop() ?? ''
    for (const block of blocks) {
      const line = block.split('\n').find((item) => item.startsWith('data:'))
      if (!line) continue
      const parsed: unknown = JSON.parse(line.slice(line.indexOf(':') + 1))
      const event = toStreamEvent(parsed)
      if (event) onEvent(event)
    }
  }
}

function ListingPage() {
  const [product, setProduct] = useState('linen tote')
  const [phase, setPhase] = useState<Phase>('idle')
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [runId, setRunId] = useState('')
  const [approvalId, setApprovalId] = useState('')

  async function post(body: Record<string, unknown>) {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        setError(await response.text())
        return
      }
      await readSse(response, (event) => {
        if (event.type === 'RUN_STARTED' && event.runId) setRunId(event.runId)
        if (event.type === 'TEXT_MESSAGE_CONTENT' && event.delta) {
          setDraft((current) => current + event.delta)
        }
        if (event.type === 'RUN_ERROR' && event.message) setError(event.message)
        if (event.type === 'RUN_FINISHED') {
          setResult(JSON.stringify(event.result, null, 2))
          setPhase('done')
        }
        if (
          event.type === 'CUSTOM' &&
          event.name === 'workflow.approval.requested'
        ) {
          const id = approvalIdFrom(event.value)
          if (!id) return
          setApprovalId(id)
          setPhase('approval')
        }
        if (
          event.type === 'CUSTOM' &&
          event.name === 'workflow.signal.awaited'
        ) {
          setPhase('signal')
        }
      })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 p-4 text-white">
      <h1 className="text-xl">Publish a listing</h1>
      <p className="text-sm text-gray-400">
        The draft is stored. Approval and the catalog event resume the same run.
      </p>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const name = product.trim()
          if (!name) return
          setDraft('')
          setResult('')
          setPhase('draft')
          void post({ action: 'start', product: name })
        }}
      >
        <input
          value={product}
          onChange={(event) => setProduct(event.target.value)}
          className="flex-1 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-sm"
          aria-label="Product"
        />
        <button
          type="submit"
          disabled={busy || product.trim().length === 0}
          className="rounded-lg bg-orange-500 px-4 py-2 text-sm disabled:opacity-50"
        >
          Draft
        </button>
      </form>
      {draft ? (
        <pre className="whitespace-pre-wrap rounded-lg bg-gray-800 p-3 text-sm">
          {draft}
        </pre>
      ) : null}
      {phase === 'approval' ? (
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            className="rounded-lg bg-orange-500 px-4 py-2 text-sm"
            onClick={() =>
              void post({ action: 'decide', runId, approvalId, approved: true })
            }
          >
            Approve
          </button>
          <button
            type="button"
            disabled={busy}
            className="rounded-lg bg-gray-700 px-4 py-2 text-sm"
            onClick={() =>
              void post({
                action: 'decide',
                runId,
                approvalId,
                approved: false,
              })
            }
          >
            Reject
          </button>
        </div>
      ) : null}
      {phase === 'signal' ? (
        <button
          type="button"
          disabled={busy}
          className="w-fit rounded-lg bg-orange-500 px-4 py-2 text-sm"
          onClick={() => void post({ action: 'published', runId })}
        >
          Catalog published
        </button>
      ) : null}
      {result ? (
        <pre className="whitespace-pre-wrap rounded-lg bg-gray-800 p-3 text-sm">
          {result}
        </pre>
      ) : null}
      {error ? <p className="text-sm text-red-400">{error}</p> : null}
    </div>
  )
}

export const Route = createFileRoute('/')({
  component: ListingPage,
})
