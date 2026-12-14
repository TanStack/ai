import { createReactPlugin } from '@tanstack/devtools-utils/react'
import type { JSX } from 'react'
import type { DevtoolsPanelProps } from '@tanstack/devtools-utils/react'
import { AiDevtoolsPanel } from './AiDevtools'

type AiDevtoolsPlugin = () => {
  render: (el: HTMLElement, props: DevtoolsPanelProps) => JSX.Element
  name: string
  id?: string
  defaultOpen?: boolean
}

const [aiDevtoolsPlugin, aiDevtoolsNoOpPlugin]: readonly [
  AiDevtoolsPlugin,
  AiDevtoolsPlugin,
] = createReactPlugin({
  Component: AiDevtoolsPanel,
  name: 'TanStack AI',
  id: 'tanstack-ai',
  defaultOpen: true,
})

export { aiDevtoolsPlugin, aiDevtoolsNoOpPlugin }
