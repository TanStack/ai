import { describe, expect, it } from 'vitest'
import { audioExtension } from '../src/audio'

describe('audioExtension', () => {
  it.each([
    ['audio/mpeg', 'mp3'],
    ['audio/mp4', 'mp4'],
    ['audio/x-m4a', 'm4a'],
    ['audio/wav', 'wav'],
    ['audio/x-wav', 'wav'],
    ['audio/webm', 'webm'],
    ['audio/webm;codecs=opus', 'webm'],
    ['Audio/OGG; codecs=opus', 'ogg'],
    ['audio/flac', 'flac'],
  ])('gives %s the extension %s', (mimeType, extension) => {
    expect(audioExtension(mimeType)).toBe(extension)
  })

  it('gives no extension for an unknown or empty type', () => {
    expect(audioExtension('audio/x-unknown')).toBeUndefined()
    expect(audioExtension('')).toBeUndefined()
  })

  it.each(['constructor', '__proto__'])(
    'gives no extension for %s, a name on every object',
    (mimeType) => {
      expect(audioExtension(mimeType)).toBeUndefined()
    },
  )
})
