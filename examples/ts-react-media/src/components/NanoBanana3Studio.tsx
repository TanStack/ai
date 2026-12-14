import { useEffect, useRef, useState } from 'react'
import { Download, Eraser, Loader2, Sparkles } from 'lucide-react'
import type { ImageGenerationResult } from '@tanstack/ai'
import type { MediaPrompt, MediaPromptPart } from '@tanstack/ai/client'
import type {
  GeminiExtendedImageAspectRatio,
  GeminiNanoBanana3ImageProviderOptions,
} from '@tanstack/ai-gemini'
import { generateNanoBanana3Fn } from '@/lib/server-functions'
import {
  byok,
  callWithByok,
  geminiByok,
  requestByokFromError,
} from '@/lib/byok'
import { readMediaFile, toImagePart } from '@/lib/media'
import type { AttachedMedia } from '@/lib/media'

type Mode = 'generate' | 'svg' | 'upscale' | 'mask' | 'video'
type Tier = '1K' | '2K' | '4K' | '8K'
type Search = 'off' | 'web' | 'image'

const MODES: Array<{ id: Mode; label: string; hint: string }> = [
  {
    id: 'generate',
    label: 'Generate',
    hint: '8K, transparent backgrounds, JPEG output, and Google Search grounding.',
  },
  {
    id: 'svg',
    label: 'SVG layers',
    hint: 'Returns an editable SVG (text stays text) plus a PNG preview.',
  },
  {
    id: 'upscale',
    label: 'Upscale',
    hint: 'Send one image and no text. 8K needs an input of at least 2K.',
  },
  {
    id: 'mask',
    label: 'Mask edit',
    hint: 'Paint over the area to change. Only the painted area is edited. Photos are shrunk to 2K max (Google rejects larger ones).',
  },
  {
    id: 'video',
    label: 'Video → image',
    hint: 'Paste a YouTube URL. The model watches it and draws an image.',
  },
]

const DEFAULT_PROMPTS: Record<Mode, string> = {
  generate: 'A glossy brass compass icon, studio lighting, isolated object',
  svg: "A mid-century poster for a jazz festival titled 'PARIS JAZZ'",
  upscale: '',
  mask: 'Replace the painted area with a bouquet of sunflowers',
  video: 'A movie poster for the key themes of this video',
}

const ASPECT_RATIOS: Array<GeminiExtendedImageAspectRatio> = [
  '1:1',
  '16:9',
  '9:16',
  '4:3',
  '3:4',
  '3:2',
  '2:3',
  '5:4',
  '4:5',
  '21:9',
  '4:1',
  '1:4',
  '8:1',
  '1:8',
]

const selectClass =
  'w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white text-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 disabled:opacity-50'

/**
 * Google's mask edit needs a base image between 512x512 and the 2K budget,
 * and a mask of the same pixel size. Redraw the photo on a canvas: that
 * scales it down and bakes in the EXIF rotation, so the mask painted over it
 * matches what Google sees.
 */
async function fitForMask(media: AttachedMedia): Promise<AttachedMedia> {
  const img = new Image()
  img.src = media.dataUrl
  await img.decode()
  const scale = Math.min(
    1,
    2048 / Math.max(img.naturalWidth, img.naturalHeight),
  )
  const w = Math.round(img.naturalWidth * scale)
  const h = Math.round(img.naturalHeight * scale)
  if (w < 512 || h < 512) {
    throw new Error(
      `Mask edits need a photo of at least 512x512 (got ${w}x${h})`,
    )
  }
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d')?.drawImage(img, 0, 0, w, h)
  const dataUrl = canvas.toDataURL('image/jpeg', 0.92)
  return {
    ...media,
    mimeType: 'image/jpeg',
    dataUrl,
    base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
  }
}

function imageSrc(image: ImageGenerationResult['images'][number]): string {
  return (
    image.url ||
    `data:${image.contentType ?? 'image/png'};base64,${image.b64Json}`
  )
}

export default function NanoBanana3Studio() {
  const [mode, setMode] = useState<Mode>('generate')
  const [prompt, setPrompt] = useState(DEFAULT_PROMPTS.generate)
  const [aspect, setAspect] = useState<GeminiExtendedImageAspectRatio>('1:1')
  const [tier, setTier] = useState<Tier>('2K')
  const [background, setBackground] = useState<
    'auto' | 'transparent' | 'opaque'
  >('transparent')
  const [mimeType, setMimeType] = useState<'image/png' | 'image/jpeg'>(
    'image/png',
  )
  const [search, setSearch] = useState<Search>('off')
  const [photo, setPhoto] = useState<AttachedMedia | null>(null)
  const [videoUrl, setVideoUrl] = useState('')
  const maskRef = useRef<HTMLCanvasElement>(null)

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ImageGenerationResult | null>(null)
  const [seconds, setSeconds] = useState(0)

  useEffect(() => {
    if (!loading) return
    const start = Date.now()
    const timer = setInterval(
      () => setSeconds(Math.round((Date.now() - start) / 1000)),
      1000,
    )
    return () => clearInterval(timer)
  }, [loading])

  const current = MODES.find((m) => m.id === mode)!
  const needsPhoto = mode === 'upscale' || mode === 'mask'
  const tiers: Array<Tier> =
    mode === 'upscale' ? ['2K', '4K', '8K'] : ['1K', '2K', '4K', '8K']

  function switchMode(next: Mode) {
    setMode(next)
    setPrompt(DEFAULT_PROMPTS[next])
    setResult(null)
    setError(null)
    setPhoto(null)
    if (next === 'upscale' && tier === '1K') setTier('2K')
  }

  function buildRequest(): {
    prompt: MediaPrompt
    size?: `${GeminiExtendedImageAspectRatio}_${Tier}`
    modelOptions?: GeminiNanoBanana3ImageProviderOptions
  } {
    const size = `${aspect}_${tier}` as const
    switch (mode) {
      case 'generate':
        return {
          prompt,
          size,
          modelOptions: {
            imageConfig: { background, mimeType },
            ...(search === 'off'
              ? {}
              : { googleSearch: { imageSearch: search === 'image' } }),
          },
        }
      case 'svg':
        return {
          prompt,
          size,
          modelOptions: { imageConfig: { task: 'svg_layering' } },
        }
      case 'upscale':
        if (!photo) throw new Error('Add an image to upscale')
        // An upscale takes no text and no aspect ratio.
        return {
          prompt: [toImagePart(photo)],
          modelOptions: { imageConfig: { task: 'upscale', imageSize: tier } },
        }
      case 'mask': {
        const canvas = maskRef.current
        if (!photo || !canvas) throw new Error('Add a photo and paint a mask')
        const mask = canvas.toDataURL('image/png')
        const maskPart: MediaPromptPart = {
          type: 'image',
          source: {
            type: 'data',
            value: mask.slice(mask.indexOf(',') + 1),
            mimeType: 'image/png',
          },
          metadata: { role: 'mask' },
        }
        return {
          prompt: [
            toImagePart(photo),
            maskPart,
            { type: 'text', content: prompt },
          ],
        }
      }
      case 'video':
        if (!videoUrl.trim()) throw new Error('Paste a YouTube URL')
        return {
          prompt: [
            { type: 'video', source: { type: 'url', value: videoUrl.trim() } },
            { type: 'text', content: prompt },
          ],
          size,
        }
    }
  }

  async function handleGenerate() {
    setError(null)
    setResult(null)
    setSeconds(0)
    setLoading(true)
    try {
      const data = buildRequest()
      await byok.prepare(geminiByok.id)
      setResult(
        await callWithByok(
          generateNanoBanana3Fn({ data, headers: byok.headers(geminiByok.id) }),
        ),
      )
    } catch (caught) {
      requestByokFromError(caught)
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setLoading(false)
    }
  }

  const canRun =
    !loading &&
    (mode === 'upscale' ? !!photo : prompt.trim().length > 0) &&
    (mode !== 'mask' || !!photo) &&
    (mode !== 'video' || videoUrl.trim().length > 0)

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">Nano Banana 3</h2>
        <p className="text-sm text-gray-400">
          <code>gemini-nano-banana-3</code> via the Interactions API. Paid tier
          only: set <code>GEMINI_API_KEY</code> or add a key in the header.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={mode === m.id}
            disabled={loading}
            onClick={() => switchMode(m.id)}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 ${
              mode === m.id
                ? 'bg-yellow-500 text-gray-900'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-gray-500 -mt-4">{current.hint}</p>

      {needsPhoto && (
        <div className="space-y-2">
          <label className="block text-sm font-medium text-gray-300">
            {mode === 'mask' ? 'Photo' : 'Image to upscale'}
          </label>
          <input
            key={mode}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={loading}
            onChange={async (e) => {
              const file = e.target.files?.[0]
              setError(null)
              try {
                const media = file ? await readMediaFile(file) : null
                setPhoto(
                  media && mode === 'mask' ? await fitForMask(media) : media,
                )
              } catch (caught) {
                setPhoto(null)
                setError(
                  caught instanceof Error ? caught.message : String(caught),
                )
              }
            }}
            className="block text-sm text-gray-400 file:mr-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:bg-gray-700 file:text-white"
          />
          {photo && mode === 'upscale' && (
            <img
              src={photo.dataUrl}
              alt="Input"
              className="max-h-48 rounded-lg border border-gray-700"
            />
          )}
          {photo && mode === 'mask' && (
            <MaskPainter photo={photo} canvasRef={maskRef} />
          )}
        </div>
      )}

      {mode === 'video' && (
        <div>
          <label className="block text-sm font-medium text-gray-300 mb-2">
            YouTube URL
          </label>
          <input
            type="url"
            value={videoUrl}
            onChange={(e) => setVideoUrl(e.target.value)}
            placeholder="https://www.youtube.com/watch?v=..."
            disabled={loading}
            className={selectClass}
          />
        </div>
      )}

      {mode !== 'upscale' && (
        <div>
          <label className="block text-sm font-medium text-gray-300 mb-2">
            Prompt
          </label>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={3}
            disabled={loading}
            className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-yellow-500 resize-none"
          />
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {mode !== 'upscale' && mode !== 'mask' && (
          <Field label="Aspect ratio">
            <select
              value={aspect}
              disabled={loading}
              onChange={(e) =>
                setAspect(
                  ASPECT_RATIOS.find((r) => r === e.target.value) ?? '1:1',
                )
              }
              className={selectClass}
            >
              {ASPECT_RATIOS.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </Field>
        )}
        {mode !== 'mask' && (
          <Field label="Resolution">
            <select
              value={tier}
              disabled={loading}
              onChange={(e) =>
                setTier(tiers.find((t) => t === e.target.value) ?? '2K')
              }
              className={selectClass}
            >
              {tiers.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </Field>
        )}
        {mode === 'generate' && (
          <>
            <Field label="Background">
              <select
                value={background}
                disabled={loading}
                onChange={(e) =>
                  setBackground(
                    e.target.value === 'auto' || e.target.value === 'opaque'
                      ? e.target.value
                      : 'transparent',
                  )
                }
                className={selectClass}
              >
                <option value="transparent">Transparent</option>
                <option value="opaque">Opaque</option>
                <option value="auto">Auto</option>
              </select>
            </Field>
            <Field label="Format">
              <select
                value={mimeType}
                disabled={loading}
                onChange={(e) =>
                  setMimeType(
                    e.target.value === 'image/jpeg'
                      ? 'image/jpeg'
                      : 'image/png',
                  )
                }
                className={selectClass}
              >
                <option value="image/png">PNG</option>
                <option value="image/jpeg">JPEG (no transparency)</option>
              </select>
            </Field>
            <Field label="Google Search">
              <select
                value={search}
                disabled={loading}
                onChange={(e) =>
                  setSearch(
                    e.target.value === 'web' || e.target.value === 'image'
                      ? e.target.value
                      : 'off',
                  )
                }
                className={selectClass}
              >
                <option value="off">Off</option>
                <option value="web">Web search</option>
                <option value="image">Web + image search</option>
              </select>
            </Field>
          </>
        )}
      </div>

      <button
        type="button"
        onClick={handleGenerate}
        disabled={!canRun}
        className="w-full px-6 py-3 bg-yellow-500 hover:bg-yellow-400 disabled:bg-gray-700 disabled:text-gray-400 disabled:cursor-not-allowed text-gray-900 font-medium rounded-lg transition-colors flex items-center justify-center gap-2"
      >
        {loading ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" />
            Generating… {seconds}s
          </>
        ) : (
          <>
            <Sparkles className="w-5 h-5" />
            Run {current.label}
          </>
        )}
      </button>

      {error && (
        <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-lg text-red-400 text-sm whitespace-pre-wrap break-words">
          {error}
        </div>
      )}

      {result && <ResultView result={result} />}
    </div>
  )
}

function Field(props: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-gray-400 mb-1">
        {props.label}
      </span>
      {props.children}
    </label>
  )
}

/**
 * Paint white over the photo. The canvas has the photo's pixel size and a
 * black fill, so `toDataURL` is the mask Google expects: same size, white =
 * edit. `mix-blend-screen` hides the black so the photo shows through.
 */
function MaskPainter(props: {
  photo: AttachedMedia
  canvasRef: React.RefObject<HTMLCanvasElement | null>
}) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const drawing = useRef(false)

  function clear() {
    const canvas = props.canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }

  useEffect(clear, [size, props.canvasRef])

  function paint(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return
    const canvas = e.currentTarget
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const rect = canvas.getBoundingClientRect()
    const scale = canvas.width / rect.width
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    ctx.arc(
      (e.clientX - rect.left) * scale,
      (e.clientY - rect.top) * scale,
      canvas.width / 30,
      0,
      Math.PI * 2,
    )
    ctx.fill()
  }

  return (
    <div className="space-y-2">
      <div className="relative inline-block max-w-full">
        <img
          src={props.photo.dataUrl}
          alt="Photo to edit"
          className="block max-w-full max-h-[480px] rounded-lg"
          onLoad={(e) =>
            setSize({
              w: e.currentTarget.naturalWidth,
              h: e.currentTarget.naturalHeight,
            })
          }
        />
        {size && (
          <canvas
            ref={props.canvasRef}
            width={size.w}
            height={size.h}
            className="absolute inset-0 w-full h-full rounded-lg mix-blend-screen opacity-70 cursor-crosshair touch-none"
            onPointerDown={(e) => {
              drawing.current = true
              e.currentTarget.setPointerCapture(e.pointerId)
              paint(e)
            }}
            onPointerMove={paint}
            onPointerUp={() => (drawing.current = false)}
          />
        )}
      </div>
      <button
        type="button"
        onClick={clear}
        className="flex items-center gap-1.5 px-3 py-1 text-xs text-gray-300 bg-gray-800 hover:bg-gray-700 rounded-md"
      >
        <Eraser className="w-3.5 h-3.5" />
        Clear mask
      </button>
    </div>
  )
}

function ResultView({ result }: { result: ImageGenerationResult }) {
  const grounding = result.grounding
  return (
    <div className="space-y-4">
      <div className="grid gap-4">
        {result.images.map((image, i) => (
          <figure key={i} className="space-y-1">
            {/* Checkerboard so transparent pixels are visible. */}
            <div className="rounded-lg overflow-hidden border border-gray-700 bg-[repeating-conic-gradient(#374151_0_25%,#1f2937_0_50%)] bg-[length:24px_24px]">
              <img
                src={imageSrc(image)}
                alt={result.text || `Result ${i + 1}`}
                className="w-full h-auto"
              />
            </div>
            <figcaption className="flex items-center justify-between text-xs text-gray-500">
              <span>{image.contentType ?? 'image'}</span>
              <a
                href={imageSrc(image)}
                download={`nano-banana-3-${i + 1}.${
                  image.contentType === 'image/svg+xml'
                    ? 'svg'
                    : image.contentType === 'image/jpeg'
                      ? 'jpg'
                      : 'png'
                }`}
                className="flex items-center gap-1 text-yellow-400 hover:text-yellow-300"
              >
                <Download className="w-3.5 h-3.5" />
                Download
              </a>
            </figcaption>
          </figure>
        ))}
      </div>

      {result.text && (
        <div className="p-3 bg-gray-800 rounded-lg text-sm text-gray-300 whitespace-pre-wrap">
          {result.text}
        </div>
      )}

      {grounding && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium text-gray-300">Grounding</h4>
          {grounding.searchSuggestions && (
            // Google requires showing this HTML as sent. A sandboxed iframe
            // keeps its styles and scripts away from the app.
            <iframe
              title="Google Search suggestions"
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              srcDoc={`<base target="_blank">${grounding.searchSuggestions}`}
              className="w-full h-24 rounded-lg bg-white"
            />
          )}
          {grounding.sources.length > 0 && (
            <ul className="space-y-1 text-sm">
              {grounding.sources.map((source) => (
                <li key={source.url} className="flex items-center gap-2">
                  {source.imageUrl && (
                    <img
                      src={source.imageUrl}
                      alt=""
                      className="w-8 h-8 rounded object-cover"
                    />
                  )}
                  <a
                    href={source.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-blue-400 hover:text-blue-300 truncate"
                  >
                    {source.title || source.url}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
