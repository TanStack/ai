import { z } from 'zod'

export const searchErrors: Partial<Record<number, string>> = {
  400: 'Enter a domain and a question of 1 to 500 characters.',
  403: 'Run site search on a local development server.',
  503: 'Set CONTEXT_DEV_API_KEY on the server.',
}

// Shared by the server and the browser, so it holds no server code. The
// server adds `run` in `routes/api.subagent-brief.ts`. The browser passes it
// to `useChat`, which types `part.subagent.input` from `inputSchema`.
export const researcher = {
  name: 'researcher',
  description:
    'Researches one focused question and returns short findings. It cannot see this chat, so the task must hold every detail it needs.',
  inputSchema: z.object({
    task: z
      .string()
      .describe(
        'What to find and what to return. The researcher sees only this text.',
      ),
  }),
} as const
