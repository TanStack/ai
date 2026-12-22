import { createSolidPlugin } from '@tanstack/devtools-utils/solid'
import type { JSX } from 'solid-js'
import type { DevtoolsPanelProps } from '@tanstack/devtools-utils/solid'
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
] = createSolidPlugin({
  Component: AiDevtoolsPanel,
  name: 'TanStack AI',
  id: 'tanstack-ai',
  defaultOpen: true,
})

export { aiDevtoolsPlugin, aiDevtoolsNoOpPlugin }
