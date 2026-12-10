import { defineGenUIAdapter } from '@tanstack/ai'
import { buildA2uiInstructions, buildA2uiToolSchema } from './catalog'
import {
  A2UI_ACTIVITY_TYPE,
  a2uiSurfaceActivity,
  extractA2uiSurfaces,
} from './store'
import { validateA2uiMessages } from './validate'
import type { GenUIAdapter } from '@tanstack/ai'
import type { A2uiAdapterOptions, A2uiSurface } from './types'

/**
 * Create a first-class A2UI adapter for TanStack AI `genUI()` and `useGenUi()`.
 * Speaks A2UI 1.0 (default) or v0.9 natively over `a2ui-surface` AG-UI
 * activity events with no intermediate Core conversion.
 */
export function a2ui(
  options: A2uiAdapterOptions = {},
): GenUIAdapter<A2uiSurface> {
  const version = options.version ?? '1.0'
  const catalogKey =
    options.catalogs?.map((c) => c.catalogId).join(',') ?? 'basic'

  return defineGenUIAdapter({
    name: 'a2ui',
    key: `a2ui:${version}:${catalogKey}`,
    server: {
      tool: {
        name: options.toolName ?? 'render_ui',
        description:
          version === 'v0.9'
            ? 'Emit A2UI v0.9 operations to create, update, or delete UI surfaces.'
            : 'Emit A2UI 1.0 messages to create, update, or delete UI surfaces.',
        inputSchema: buildA2uiToolSchema(options),
      },
      instructions: () => buildA2uiInstructions(options),
      createSession() {
        return {
          execute(args, context) {
            const checked = validateA2uiMessages(args, options)
            if (checked.issues.length > 0) {
              return {
                status: 'failed',
                applied: 0,
                issues: checked.issues,
                warnings: checked.warnings,
              }
            }
            const activityId = `${A2UI_ACTIVITY_TYPE}:${context?.toolCallId ?? Date.now()}`
            context?.emitActivity?.(a2uiSurfaceActivity, activityId, {
              a2ui_operations: checked.messages,
            })
            return {
              status: 'rendered',
              applied: checked.messages.length,
              issues: checked.warnings,
            }
          },
        }
      },
    },
    client: {
      extractSurfaces: extractA2uiSurfaces,
    },
  })
}
