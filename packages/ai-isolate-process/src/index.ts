/**
 * @tanstack/ai-isolate-process
 *
 * Child-process driver for TanStack AI Code Mode. Every execution runs in its own single-use Node process that
 * holds no secrets, and tools keep running in your server process.
 *
 * @example
 * ```typescript
 * import { createCodeMode } from '@tanstack/ai-code-mode'
 * import { createProcessIsolateDriver } from '@tanstack/ai-isolate-process'
 *
 * const driver = createProcessIsolateDriver()
 * const { tool, systemPrompt } = createCodeMode({ driver, tools })
 * ```
 *
 * @packageDocumentation
 */

export { createProcessIsolateDriver } from './isolate-driver'
export type { LinuxIsolation } from './linux'
export type {
  ProcessEngine,
  ProcessIsolateDriver,
  ProcessIsolateDriverConfig,
} from './types'
