import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

test('a cancelled capture cannot replace or clean up the next capture', async ({
  page,
}) => {
  await page.route('**/audio-recorder-test', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  )
  await page.goto('/audio-recorder-test')
  const moduleUrl = `/@fs/${resolve('../../packages/ai-client/src/audio-recorder.ts')}`
  const result = await page.evaluate(async (url) => {
    const { AudioRecorder } = await import(/* @vite-ignore */ url)
    const tracks: Array<{ stopped: boolean; stop: () => void }> = []
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const track = {
            stopped: false,
            stop() {
              this.stopped = true
            },
          }
          tracks.push(track)
          return { getTracks: () => [track] }
        },
      },
    })
    let capture = 0
    class Recorder {
      mimeType = 'audio/webm'
      ondataavailable: ((event: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      onerror = null
      start() {}
      stop() {
        this.ondataavailable?.({
          data: new Blob([new Uint8Array([++capture])]),
        })
        this.onstop?.()
      }
    }
    Object.defineProperty(window, 'MediaRecorder', {
      configurable: true,
      value: Recorder,
    })
    const originalRead = Blob.prototype.arrayBuffer
    const releases: Array<() => void> = []
    let firstReadDone!: () => void
    const firstRead = new Promise<void>((resolveRead) => {
      firstReadDone = resolveRead
    })
    let readIndex = 0
    Blob.prototype.arrayBuffer = async function () {
      const index = readIndex++
      await new Promise<void>((resolveRead) => releases.push(resolveRead))
      const buffer = await originalRead.call(this)
      if (index === 0) firstReadDone()
      return buffer
    }
    const recorder = new AudioRecorder()
    await recorder.start()
    const first = recorder.stop().then(
      () => 'resolved',
      (error: Error) => error.message,
    )
    recorder.cancel()
    await recorder.start()
    const second = recorder.stop()
    releases[0]!()
    await firstRead
    await Promise.resolve()
    const state = recorder.state
    const secondTrackStopped = tracks[1]!.stopped
    releases[1]!()
    const recording = await second
    Blob.prototype.arrayBuffer = originalRead
    return {
      first: await first,
      bytes: Array.from(new Uint8Array(await recording.blob.arrayBuffer())),
      base64: recording.base64,
      state,
      secondTrackStopped,
      trackStoppedAfterStop: tracks[1]!.stopped,
    }
  }, moduleUrl)
  expect(result).toEqual({
    first: 'Recording cancelled',
    bytes: [2],
    base64: 'Ag==',
    state: 'stopping',
    secondTrackStopped: false,
    trackStoppedAfterStop: true,
  })
})
