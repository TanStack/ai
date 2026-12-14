import { constructCoreClass } from '@tanstack/devtools-utils/solid/class'

export interface AiDevtoolsInit {}

// Re-exported so declaration emit can name the plugin props. They come from
// `@tanstack/devtools`, which this package otherwise only reaches through a
// nested install of `@tanstack/devtools-utils`.
export type { TanStackDevtoolsPluginProps } from '@tanstack/devtools'

const [AiDevtoolsCore, AiDevtoolsCoreNoOp] = constructCoreClass(
  () => import('./components/Shell'),
)

export { AiDevtoolsCore, AiDevtoolsCoreNoOp }
