import type { Page } from 'playwright-core'

/**
 * Receive PNGs as Chromium paints. Keep the latest frame for observation,
 * then take a fresh screenshot before acting. Abort to stop the stream.
 */
export async function watchBrowserFrames({
  page,
  signal,
  onFrame,
}: {
  page: Page
  signal: AbortSignal
  onFrame: (png: Uint8Array) => void
}) {
  signal.throwIfAborted()
  const session = await page.context().newCDPSession(page)
  let stop: (() => void) | undefined
  let closed: (() => void) | undefined
  try {
    if (signal.aborted) return
    await new Promise<void>((resolve, reject) => {
      stop = () => resolve()
      signal.addEventListener('abort', stop, { once: true })
      closed = () => reject(new Error('Browser frame stream closed'))
      // Older Playwright sessions do not emit close when their page closes.
      if (page.isClosed()) return closed()
      page.once('close', closed)
      session.once('close', closed)
      session.on('Page.screencastFrame', ({ data, sessionId }) => {
        if (signal.aborted || !stop) return
        try {
          onFrame(Buffer.from(data, 'base64'))
          void session
            .send('Page.screencastFrameAck', { sessionId })
            .catch(reject)
        } catch (error) {
          reject(error)
        }
      })
      void session
        .send('Page.startScreencast', {
          format: 'png',
          maxFramesInFlight: 1,
          sendLastFrame: true,
        })
        .catch(reject)
    })
  } finally {
    if (closed) {
      page.off('close', closed)
      session.off('close', closed)
    }
    if (stop) signal.removeEventListener('abort', stop)
    stop = undefined
    await session.detach().catch(() => {})
  }
}
