import { createReactPanel } from '@tanstack/devtools-utils/react'
import { AiDevtoolsCore } from '@tanstack/ai-devtools-core/production'
import type { JSX } from 'react'
import type { DevtoolsPanelProps } from '@tanstack/devtools-utils/react'

export interface AiDevtoolsReactInit extends DevtoolsPanelProps {}

// Name the panel with `DevtoolsPanelProps`. The factory's inferred props are
// `TanStackDevtoolsPluginProps`, which is not a direct dependency, so `tsc`
// cannot emit that name.
const [AiDevtoolsPanel, AiDevtoolsPanelNoOp]: readonly [
  (props: DevtoolsPanelProps) => JSX.Element,
  (props: DevtoolsPanelProps) => JSX.Element,
] = createReactPanel(AiDevtoolsCore)

export { AiDevtoolsPanel, AiDevtoolsPanelNoOp }
