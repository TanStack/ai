import { useEffect, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { useChat } from '@tanstack/ai-vue'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { SubscribeConnectionAdapter } from '@tanstack/ai-vue'
import type { App } from 'vue'

/**
 * Harness page for Vue `useChat({ live: true })`. The server renders the Vue
 * app, and the buttons hydrate and unmount it. The connection is a local fake
 * that counts its open subscriptions.
 */
export const Route = createFileRoute('/vue-live-chat')({
  component: VueLiveChatPage,
  loader: () => renderOnServer(),
})

const renderOnServer = createServerFn().handler(async () => {
  let open = 0
  const html = await renderToString(
    createLiveChat((change) => (open += change)),
  )
  return { html: { __html: html }, open }
})

function createLiveChat(onOpenChange: (change: number) => void) {
  const connection: SubscribeConnectionAdapter = {
    subscribe: (signal) => {
      onOpenChange(1)
      const closed = new Promise<{ done: true; value: undefined }>(
        (resolve) => {
          signal?.addEventListener('abort', () => {
            onOpenChange(-1)
            resolve({ done: true, value: undefined })
          })
        },
      )
      return { [Symbol.asyncIterator]: () => ({ next: () => closed }) }
    },
    send: async () => {},
  }
  return createSSRApp({
    setup() {
      const { isSubscribed } = useChat({
        threadId: 'vue-live-chat',
        connection,
        live: true,
      })
      return () =>
        h('p', { 'data-testid': 'is-subscribed' }, String(isSubscribed.value))
    },
  })
}

function VueLiveChatPage() {
  const server = Route.useLoaderData()
  const container = useRef<HTMLDivElement>(null)
  const app = useRef<App | null>(null)
  const [open, setOpen] = useState(0)
  const [ready, setReady] = useState(false)
  const unmount = () => {
    app.current?.unmount()
    app.current = null
  }
  useEffect(() => {
    setReady(true)
    return unmount
  }, [])

  return (
    <main>
      <button
        type="button"
        data-testid="mount"
        disabled={!ready}
        onClick={() => {
          if (app.current) return
          app.current = createLiveChat((change) =>
            setOpen((current) => current + change),
          )
          app.current.mount(container.current!)
        }}
      >
        Mount
      </button>
      <button
        type="button"
        data-testid="unmount"
        disabled={!ready}
        onClick={unmount}
      >
        Unmount
      </button>
      <output data-testid="server-subscriptions">{server.open}</output>
      <output data-testid="browser-subscriptions">{open}</output>
      {/* Keep one object: a new one makes React write the server HTML again, over the Vue app. */}
      <div ref={container} dangerouslySetInnerHTML={server.html} />
    </main>
  )
}
