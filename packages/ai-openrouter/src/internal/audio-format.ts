export function openRouterAudioFormat(
  mimeType: string | undefined,
  endpoint: 'chat' | 'responses',
): string {
  const mime = mimeType?.split(';')[0]?.trim().toLowerCase()
  if (!mime || mime === 'audio/mpeg' || mime === 'audio/mp3') return 'mp3'
  if (mime === 'audio/wav' || mime === 'audio/x-wav') return 'wav'
  if (endpoint === 'chat' && mime === 'audio/ogg') return 'ogg'
  throw new Error(
    `Unsupported OpenRouter ${endpoint} audio MIME type: ${mimeType}`,
  )
}
