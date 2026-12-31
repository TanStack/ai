import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/generations/image')({
  beforeLoad: () => {
    throw redirect({
      to: '/media',
      search: { tab: 'image', transports: true },
      replace: true,
    })
  },
})
