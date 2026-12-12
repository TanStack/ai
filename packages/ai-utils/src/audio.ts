/**
 * The file extension of each audio media type. A transcription API such as
 * OpenAI's tells the format of an upload from its file name and type.
 */
const AUDIO_EXTENSIONS = new Map<string, string>(
  Object.entries({
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mpga': 'mpga',
    'audio/mp4': 'mp4',
    'video/mp4': 'mp4',
    'audio/m4a': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/wav': 'wav',
    'audio/wave': 'wav',
    'audio/x-wav': 'wav',
    'audio/vnd.wave': 'wav',
    'audio/webm': 'webm',
    'video/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/flac': 'flac',
    'audio/x-flac': 'flac',
  }),
)

/**
 * The file extension for an audio media type, such as `webm` for
 * `audio/webm;codecs=opus`. Parameters and case are ignored. `undefined`
 * for a type with no known extension.
 */
export function audioExtension(mimeType: string): string | undefined {
  const essence = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  return AUDIO_EXTENSIONS.get(essence)
}
