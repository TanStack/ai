import { createPreactPlugin } from '@tanstack/devtools-utils/preact'
import type { JSX } from 'preact'
import type { DevtoolsPanelProps } from '@tanstack/devtools-utils/preact'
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
] = createPreactPlugin({
  Component: AiDevtoolsPanel,
  name: 'TanStack AI',
  id: 'tanstack-ai',
  defaultOpen: true,
})

export { aiDevtoolsPlugin, aiDevtoolsNoOpPlugin }
