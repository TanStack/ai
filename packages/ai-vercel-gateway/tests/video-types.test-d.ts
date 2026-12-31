import { generateVideo } from '@tanstack/ai'
import { createVercelGatewayVideo } from '../src/adapters/video'

// Compile-only checks: the closures are type-checked, never called.
const veo = createVercelGatewayVideo('google/veo-3.1-generate-001', 'k')

export const validCall = () =>
  generateVideo({
    threadId: 'thread-1',
    adapter: veo,
    prompt: 'A paper boat on a rainy street',
    size: '16:9',
    duration: 8,
    modelOptions: { resolution: '4k' },
  })

export const snappedDuration = () =>
  generateVideo({
    threadId: 'thread-1',
    adapter: veo,
    prompt: 'A paper boat on a rainy street',
    duration: veo.snapDuration(7),
  })

export const wrongDuration = () =>
  generateVideo({
    threadId: 'thread-1',
    adapter: veo,
    prompt: 'A paper boat on a rainy street',
    // @ts-expect-error veo-3.1 takes 4, 6 or 8 seconds
    duration: 7,
  })

export const wrongSize = () =>
  generateVideo({
    threadId: 'thread-1',
    adapter: veo,
    prompt: 'A paper boat on a rainy street',
    // @ts-expect-error veo-3.1 has no 21:9 aspect ratio
    size: '21:9',
  })

export const wrongResolution = () =>
  generateVideo({
    threadId: 'thread-1',
    adapter: veo,
    prompt: 'A paper boat on a rainy street',
    // @ts-expect-error veo-3.1 has no 480p resolution
    modelOptions: { resolution: '480p' },
  })

export const audioPromptFails = () =>
  generateVideo({
    threadId: 'thread-1',
    adapter: createVercelGatewayVideo('alibaba/happywan', 'k'),
    prompt: [
      {
        // @ts-expect-error video models do not take audio prompt parts
        type: 'audio',
        source: { type: 'url', value: 'https://cdn.test/a.mp3' },
      },
    ],
  })

// A model with no listed durations takes any number.
export const anyDuration = () =>
  generateVideo({
    threadId: 'thread-1',
    adapter: createVercelGatewayVideo('topaz/proteus', 'k'),
    prompt: [
      {
        type: 'video',
        source: { type: 'url', value: 'https://cdn.test/a.mp4' },
      },
    ],
    duration: 13,
  })
