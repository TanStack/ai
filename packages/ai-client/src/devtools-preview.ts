export interface AIDevtoolsDisplayOptions {
  name?: string
}

export interface AIDevtoolsClientMetadata extends AIDevtoolsDisplayOptions {
  framework?: string
  hookName: string
  outputKind?: 'chat' | 'text' | 'structured' | 'image' | 'video' | 'audio'
}

export interface AIDevtoolsGenerationProgress {
  value: number
  message?: string
}

export interface AIDevtoolsGenerationMediaItem {
  src: string
  sourceType: 'url' | 'base64'
  mimeType?: string
  format?: string
  duration?: number
}

export interface AIDevtoolsGenerationVideoJob {
  jobId: string
  status?: string
  progress?: number
  error?: string
}

export type AIDevtoolsGenerationPreview =
  | {
      kind: 'image'
      items: Array<AIDevtoolsGenerationMediaItem>
    }
  | {
      kind: 'audio'
      items: Array<AIDevtoolsGenerationMediaItem>
    }
  | {
      kind: 'video'
      items: Array<AIDevtoolsGenerationMediaItem>
      job?: AIDevtoolsGenerationVideoJob
    }
  | {
      kind: 'text'
      text: string
    }
  | {
      kind: 'structured'
      value: unknown
    }
  | {
      kind: 'empty'
    }

export interface AIDevtoolsGenerationPreviewInput {
  outputKind?: AIDevtoolsClientMetadata['outputKind']
  result: unknown
  videoStatus?: unknown
}

export function createAIDevtoolsGenerationPreview(
  input: AIDevtoolsGenerationPreviewInput,
): AIDevtoolsGenerationPreview {
  if (input.outputKind === 'image') {
    return imagePreviewFromResult(input.result)
  }

  if (input.outputKind === 'audio') {
    return audioPreviewFromResult(input.result)
  }

  if (input.outputKind === 'video') {
    return videoPreviewFromResult(input.result, input.videoStatus)
  }

  if (input.outputKind === 'text') {
    return textPreviewFromResult(input.result)
  }

  if (input.result === null || input.result === undefined) {
    return { kind: 'empty' }
  }

  return {
    kind: 'structured',
    value: input.result,
  }
}

type UnknownRecord = { [key: string]: unknown }

function imagePreviewFromResult(result: unknown): AIDevtoolsGenerationPreview {
  const record = asRecord(result)
  const images = Array.isArray(record?.images) ? record.images : []
  const items = images
    .map((image) => mediaItemFromSource(image, 'image/png'))
    .filter(isGenerationMediaItem)

  if (items.length === 0 && result !== null && result !== undefined) {
    const directItem = mediaItemFromSource(result, 'image/png')
    if (directItem) {
      items.push(directItem)
    }
  }

  return { kind: 'image', items }
}

function audioPreviewFromResult(result: unknown): AIDevtoolsGenerationPreview {
  const record = asRecord(result)
  const audio = record?.audio
  const resultContentType = stringField(record, 'contentType')
  const format = stringField(record, 'format')
  const mimeType = resultContentType ?? mimeTypeFromAudioFormat(format)

  const items: Array<AIDevtoolsGenerationMediaItem> = []
  const directItem =
    typeof audio === 'string'
      ? base64MediaItem(audio, mimeType, {
          format,
          duration: numberField(record, 'duration'),
        })
      : mediaItemFromSource(audio, mimeType, {
          format,
        })

  if (directItem) {
    items.push(directItem)
  }

  return { kind: 'audio', items }
}

function videoPreviewFromResult(
  result: unknown,
  videoStatus: unknown,
): AIDevtoolsGenerationPreview {
  const resultRecord = asRecord(result)
  const statusRecord = asRecord(videoStatus)
  const item =
    mediaItemFromSource(result, 'video/mp4') ??
    mediaItemFromSource(videoStatus, 'video/mp4')
  const items = item ? [item] : []
  const job = videoJobFromStatus(statusRecord ?? resultRecord)

  return {
    kind: 'video',
    items,
    ...(job ? { job } : {}),
  }
}

function textPreviewFromResult(result: unknown): AIDevtoolsGenerationPreview {
  const record = asRecord(result)
  const text =
    stringField(record, 'text') ??
    stringField(record, 'summary') ??
    stringField(record, 'content') ??
    (typeof result === 'string' ? result : undefined)

  if (text !== undefined) {
    return { kind: 'text', text }
  }

  if (result === null || result === undefined) {
    return { kind: 'empty' }
  }

  return {
    kind: 'structured',
    value: result,
  }
}

function videoJobFromStatus(
  record: UnknownRecord | undefined,
): AIDevtoolsGenerationVideoJob | undefined {
  const jobId = stringField(record, 'jobId')
  if (!jobId) return undefined

  return {
    jobId,
    ...(stringField(record, 'status')
      ? { status: stringField(record, 'status') }
      : {}),
    ...(numberField(record, 'progress') !== undefined
      ? { progress: numberField(record, 'progress') }
      : {}),
    ...(stringField(record, 'error')
      ? { error: stringField(record, 'error') }
      : {}),
  }
}

function mediaItemFromSource(
  value: unknown,
  defaultMimeType: string,
  extras: {
    format?: string
    duration?: number
  } = {},
): AIDevtoolsGenerationMediaItem | undefined {
  const record = asRecord(value)
  if (!record) return undefined

  const explicitContentType =
    stringField(record, 'contentType') ?? stringField(record, 'mimeType')
  const duration = numberField(record, 'duration') ?? extras.duration
  const format = stringField(record, 'format') ?? extras.format
  const url = stringField(record, 'url')
  if (url) {
    return {
      src: url,
      sourceType: 'url',
      ...(explicitContentType ? { mimeType: explicitContentType } : {}),
      ...(format ? { format } : {}),
      ...(duration !== undefined ? { duration } : {}),
    }
  }

  const b64Json = stringField(record, 'b64Json')
  if (!b64Json) return undefined

  return base64MediaItem(b64Json, explicitContentType ?? defaultMimeType, {
    format,
    duration,
  })
}

function base64MediaItem(
  value: string,
  mimeType: string | undefined,
  extras: {
    format?: string
    duration?: number
  } = {},
): AIDevtoolsGenerationMediaItem {
  const src = value.startsWith('data:')
    ? value
    : `data:${mimeType ?? 'application/octet-stream'};base64,${value}`

  return {
    src,
    sourceType: 'base64',
    ...(mimeType ? { mimeType } : {}),
    ...(extras.format ? { format: extras.format } : {}),
    ...(extras.duration !== undefined ? { duration: extras.duration } : {}),
  }
}

function mimeTypeFromAudioFormat(format: string | undefined): string {
  if (!format) return 'audio/mpeg'
  if (format === 'mp3') return 'audio/mpeg'
  return `audio/${format}`
}

function asRecord(value: unknown): UnknownRecord | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  return value as UnknownRecord
}

function stringField(
  record: UnknownRecord | undefined,
  field: string,
): string | undefined {
  const value = record?.[field]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function numberField(
  record: UnknownRecord | undefined,
  field: string,
): number | undefined {
  const value = record?.[field]
  return typeof value === 'number' ? value : undefined
}

function isGenerationMediaItem(
  value: AIDevtoolsGenerationMediaItem | undefined,
): value is AIDevtoolsGenerationMediaItem {
  return Boolean(value)
}
