import type { ComputerDriver } from '../src/types'

type Call = [string, ...Array<unknown>]

export const ZOOM_BYTES = new Uint8Array([1, 2, 3])

/** A driver that records every call in order. */
export function createDriver(
  options: { zoom?: boolean; cursor?: boolean } = {},
) {
  const calls: Array<Call> = []
  const record =
    (name: string) =>
    async (...args: Array<unknown>) => {
      calls.push([name, ...args])
    }
  const driver: ComputerDriver = {
    display: { width: 1024, height: 768 },
    environment: 'browser',
    screenshot: async () => new Uint8Array(),
    click: record('click'),
    move: record('move'),
    mouseDown: record('mouseDown'),
    mouseUp: record('mouseUp'),
    scroll: record('scroll'),
    keyDown: record('keyDown'),
    keyUp: record('keyUp'),
    press: record('press'),
    type: record('type'),
  }
  if (options.zoom) {
    driver.zoom = async (region) => {
      calls.push(['zoom', region])
      return ZOOM_BYTES
    }
  }
  if (options.cursor) {
    driver.cursorPosition = async () => ({ x: 7, y: 9 })
  }
  return { driver, calls }
}
