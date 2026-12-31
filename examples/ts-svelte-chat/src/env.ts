import { defineEnvVars } from '@sveltejs/kit/env'

const optionalKey = { schema: (value: string | undefined) => value }

export const variables = defineEnvVars({
  OPENAI_API_KEY: optionalKey,
  ANTHROPIC_API_KEY: optionalKey,
  GEMINI_API_KEY: optionalKey,
  ZAI_API_KEY: optionalKey,
})
