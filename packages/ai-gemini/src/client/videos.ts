// `operations.getVideosOperation` of @google/genai for the Gemini Developer
// API. Loaded on the first video call, so the text adapters do not bundle it.
// `models.generateVideos` is Vertex-only in the SDK, so this file does not
// build that request.
import { pick, tBytes } from './convert'
import type {
  GenerateVideosOperation,
  GeneratedVideo,
  Video,
} from '@google/genai'

/** The fields of a video operation that the SDK fills. */
export type GeminiVideosOperation = Pick<
  GenerateVideosOperation,
  'name' | 'metadata' | 'done' | 'error' | 'response'
>

type WireVideo = { uri?: string; encodedVideo?: string; encoding?: string }

/** The JSON of a video long-running operation. */
export type WireVideosOperation = Omit<GeminiVideosOperation, 'response'> & {
  response?: {
    generateVideoResponse?: {
      generatedSamples?: Array<{ video?: WireVideo }>
      raiMediaFilteredCount?: number
      raiMediaFilteredReasons?: Array<string>
    }
  }
}

function videoFromWire(video: WireVideo) {
  const to: Video = {}
  if (video.uri != null) to.uri = video.uri
  if (video.encodedVideo != null) to.videoBytes = tBytes(video.encodedVideo)
  if (video.encoding != null) to.mimeType = video.encoding
  return to
}

/** Port of `generateVideosOperationFromMldev`. */
export function videosOperationFromWire(json: WireVideosOperation) {
  const to: GeminiVideosOperation = pick(json, [
    'name',
    'metadata',
    'done',
    'error',
  ])
  const response = json.response?.generateVideoResponse
  if (response != null) {
    to.response = pick(response, [
      'raiMediaFilteredCount',
      'raiMediaFilteredReasons',
    ])
    if (response.generatedSamples != null) {
      to.response.generatedVideos = response.generatedSamples.map((sample) => {
        const video: GeneratedVideo = {}
        if (sample.video != null) video.video = videoFromWire(sample.video)
        return video
      })
    }
  }
  return to
}
