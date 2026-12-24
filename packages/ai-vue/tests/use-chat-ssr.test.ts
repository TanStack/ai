// @vitest-environment node
import { createSSRApp, defineComponent, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it, vi } from 'vitest'
import { useChat } from '../src/use-chat'
import { createPushableSubscribeConnection } from './test-utils'

describe('useChat server rendering', () => {
  it('does not open the live subscription', async () => {
    const { connection } = createPushableSubscribeConnection()
    const subscribe = vi.spyOn(connection, 'subscribe')
    const Chat = defineComponent({
      setup() {
        const { isSubscribed } = useChat({
          threadId: 'thread-1',
          connection,
          live: true,
        })
        return () => h('p', String(isSubscribed.value))
      },
    })

    const html = await renderToString(createSSRApp(Chat))

    expect(subscribe).not.toHaveBeenCalled()
    expect(html).toBe('<p>false</p>')
  })
})
