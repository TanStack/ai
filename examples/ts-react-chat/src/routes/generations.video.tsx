import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/generations/video')({
  beforeLoad: () => {
    throw redirect({
      to: '/media',
      search: { tab: 'video', transports: true },
      replace: true,
    })
  },
})
