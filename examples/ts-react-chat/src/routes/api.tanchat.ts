import { createFileRoute } from '@tanstack/react-router'
import { handleChat } from '@/lib/tanchat.server'

export const Route = createFileRoute('/api/tanchat')({
  server: {
    handlers: {
      POST: ({ request }) => handleChat(request),
    },
  },
})
