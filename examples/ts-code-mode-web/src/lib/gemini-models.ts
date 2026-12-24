// https://aistudio.google.com/docs/latest-model
export const GEMINI_OPTIONS = [
  { provider: 'gemini', model: 'gemini-helium', label: 'Gemini Helium' },
  { provider: 'gemini', model: 'gemini-4-neon', label: 'Gemini 4 Neon' },
  { provider: 'gemini', model: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
  {
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
  },
] as const
