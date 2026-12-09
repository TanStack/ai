---
title: "Gemini Image Features"
id: gemini-image-features
order: 5.6
description: "Use Nano Banana 3 with generateImage(): transparent assets, upscaling, layered SVG, mask edits, video input, and Google Search grounding."
keywords:
  - tanstack ai
  - gemini
  - nano banana 3
  - transparent background
  - upscale
  - svg
  - inpaint
  - google search grounding
---

Set `modelOptions.imageConfig` on `geminiImage('gemini-nano-banana-3')` to get transparent PNGs, upscales, and layered SVGs. Each section below is one `generateImage()` call. Start with [Image Generation](./image-generation) if you have no image route yet.

Nano Banana 3 is on the paid tier of the Gemini API only.

## Make a transparent asset

Set `background: 'transparent'`. The model returns an RGBA PNG.

```typescript
import { generateImage } from '@tanstack/ai'
import { geminiImage } from '@tanstack/ai-gemini'

const result = await generateImage({
  adapter: geminiImage('gemini-nano-banana-3'),
  prompt: 'A brass steampunk compass game icon with crisp edges',
  threadId: 'thread-1',
  size: '1:1_2K',
  modelOptions: {
    imageConfig: { background: 'transparent' },
  },
})

console.log(result.images[0]?.contentType) // 'image/png'
```

What to know:

- `background` takes `'auto'` (the default), `'transparent'`, or `'opaque'`.
- `mimeType` takes `'image/png'` or `'image/jpeg'`. When you do not set it, transparent images are PNG and opaque images are JPEG.
- `'transparent'` with `mimeType: 'image/jpeg'` fails with a 400 error.
- Do not write "white background" in the prompt. Write "isolated on a transparent background".

## Upscale an image

Set `task: 'upscale'` and send only images. The model returns each image at `imageSize`.

```typescript
import { generateImage } from '@tanstack/ai'
import { geminiImage } from '@tanstack/ai-gemini'
import { photoBase64 } from './photo'

const result = await generateImage({
  adapter: geminiImage('gemini-nano-banana-3'),
  prompt: [
    {
      type: 'image',
      source: { type: 'data', value: photoBase64, mimeType: 'image/jpeg' },
    },
  ],
  threadId: 'thread-1',
  modelOptions: {
    imageConfig: { task: 'upscale', imageSize: '4K' },
  },
})
```

Rules for an upscale:

- Send 1 to 14 images and no text. A text part fails with a 400 error.
- `imageSize` is `'2K'` (the default), `'4K'`, or `'8K'`. For `'8K'`, the input must be at least 2K.
- Do not set an aspect ratio. Leave `size` out.

## Get an editable SVG

Set `task: 'svg_layering'`. The result has two images: the SVG and a PNG preview.

```typescript
import { generateImage } from '@tanstack/ai'
import { geminiImage } from '@tanstack/ai-gemini'

const result = await generateImage({
  adapter: geminiImage('gemini-nano-banana-3'),
  prompt: "A mid-century poster for a jazz festival titled 'PARIS JAZZ'",
  threadId: 'thread-1',
  size: '3:4_2K',
  modelOptions: {
    imageConfig: { task: 'svg_layering' },
  },
})

const svg = result.images.find((image) => image.contentType === 'image/svg+xml')
```

The SVG keeps text in `<text>` elements, so you can edit it. An SVG request is single-turn: you cannot continue it with `previous_interaction_id`.

## Edit inside a mask

Send the photo, then a mask with `metadata: { role: 'mask' }`. White pixels in the mask mark the area to change.

```typescript
import { generateImage } from '@tanstack/ai'
import { geminiImage } from '@tanstack/ai-gemini'
import { photoBase64, maskBase64 } from './images'

const result = await generateImage({
  adapter: geminiImage('gemini-nano-banana-3'),
  prompt: [
    {
      type: 'image',
      source: { type: 'data', value: photoBase64, mimeType: 'image/png' },
    },
    {
      type: 'image',
      source: { type: 'data', value: maskBase64, mimeType: 'image/png' },
      metadata: { role: 'mask' },
    },
    { type: 'text', content: 'Replace the mug with a terracotta mug' },
  ],
  threadId: 'thread-1',
})
```

What to know:

- The mask must be a PNG with the same pixel size as the photo. It needs at least one white pixel.
- The photo must be at least 512x512 and no larger than 2K, for example 2048x1536. A larger photo fails with `400 Request contains an invalid argument`, so scale it down first.
- The aspect ratio of the photo can be at most 8:1.
- Apply the EXIF rotation of a camera photo before you make the mask. The model uses the rotated size.
- With one other image, the adapter marks it as the image to edit. With more images, the model picks it.

## Make an image from a video

Add a video part. A YouTube URL or a file from the [Files API](../advanced/files-api) works.

```typescript
import { generateImage } from '@tanstack/ai'
import { geminiImage } from '@tanstack/ai-gemini'

const result = await generateImage({
  adapter: geminiImage('gemini-nano-banana-3'),
  prompt: [
    {
      type: 'video',
      source: {
        type: 'url',
        value: 'https://www.youtube.com/watch?v=UTdfxFyOQTI',
      },
    },
    { type: 'text', content: 'A poster for the key themes of this video' },
  ],
  threadId: 'thread-1',
  size: '16:9_2K',
})
```

## Ground an image in Google Search

Set `googleSearch` to let the model search before it draws. `{ imageSearch: true }` also searches Google Images.

When you use grounding, Google requires your app to show `result.grounding.searchSuggestions`. Show the sources too.

1. Turn on search in the route:

```typescript
import {
  generateImage,
  generationParamsFromRequest,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { geminiImage } from '@tanstack/ai-gemini'

export async function POST(request: Request) {
  const { input, threadId } = await generationParamsFromRequest('image', request)
  if (typeof input.prompt !== 'string') {
    return new Response('Send a text prompt.', { status: 400 })
  }

  const stream = generateImage({
    adapter: geminiImage('gemini-nano-banana-3'),
    prompt: input.prompt,
    threadId,
    modelOptions: { googleSearch: { imageSearch: true } },
    stream: true,
  })
  return toServerSentEventsResponse(stream)
}
```

2. Show the image, the suggestions, and the sources in the component:

```tsx
import { fetchServerSentEvents, useGenerateImage } from '@tanstack/ai-react'

export function GroundedImage() {
  const { generate, result } = useGenerateImage({
    connection: fetchServerSentEvents('/api/generate/image'),
    threadId: 'grounded-images',
  })
  const grounding = result?.grounding

  return (
    <div>
      <button onClick={() => generate({ prompt: 'Today in Paris, as a postcard' })}>
        Generate
      </button>
      {result?.images.map((image, i) => (
        <img
          key={i}
          src={image.url || `data:${image.contentType};base64,${image.b64Json}`}
          alt={result.text || 'Generated image'}
        />
      ))}
      {grounding?.searchSuggestions && (
        <div dangerouslySetInnerHTML={{ __html: grounding.searchSuggestions }} />
      )}
      <ul>
        {grounding?.sources.map((source) => (
          <li key={source.url}>
            <a href={source.url}>{source.title || source.url}</a>
          </li>
        ))}
      </ul>
    </div>
  )
}
```

Click **Generate**. The image shows with the Google suggestion chips and a link to each source page.

`searchSuggestions` is HTML from Google. Render it as Google sends it. Image Search does not work on `gemini-3-pro-image` or `gemini-3.1-flash-lite-image`, and it cannot search for people.

The full list of sizes and options for each model is in [Image Generation: Advanced](./image-generation-advanced#gemini-native-models-nano-banana).
