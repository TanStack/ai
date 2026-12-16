import { a2ui as standardA2ui } from '@standard_ui/a2ui'
import { defineActivityType, defineGenUIAdapter } from '@tanstack/ai'
import type { GenUISurface } from '@tanstack/ai'
import { a2ui } from '@tanstack/ai-a2ui'
import { standardUI } from '@tanstack/ai-standard-ui'

export type GenUiMode = 'a2ui' | 'standard-ui' | 'custom'

export interface MetricSurface {
  surfaceId: string
  title: string
  value: string
}

function isMetricSurface(value: unknown): value is MetricSurface {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as MetricSurface).surfaceId === 'string' &&
    typeof (value as MetricSurface).title === 'string' &&
    typeof (value as MetricSurface).value === 'string'
  )
}

const metricCardActivity = defineActivityType({
  activityType: 'e2e.metric-card',
  contentSchema: {
    '~standard': {
      version: 1,
      vendor: 'e2e-custom-metric',
      validate(value: unknown) {
        if (isMetricSurface(value)) return { value }
        return { issues: [{ message: 'Invalid metric surface.' }] }
      },
    },
  },
})

export const customMetricAdapter = defineGenUIAdapter<MetricSurface>({
  name: 'e2e-custom-metric',
  server: {
    instructions: 'Call render_metric to display a custom metric card.',
    tool: {
      name: 'render_metric',
      description: 'Render a metric card surface.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['surfaceId', 'title', 'value'],
        properties: {
          surfaceId: { type: 'string' },
          title: { type: 'string' },
          value: { type: 'string' },
        },
      },
    },
    createSession() {
      return {
        execute(input, context) {
          if (!isMetricSurface(input)) {
            return { ok: false, error: 'Invalid metric payload' }
          }
          context?.emitActivity?.(metricCardActivity, input.surfaceId, input)
          return { ok: true, surfaceId: input.surfaceId }
        },
      }
    },
  },
  client: {
    extractSurfaces(messages) {
      const out: Array<GenUISurface<MetricSurface>> = []
      for (const message of messages) {
        for (const part of message.parts) {
          if (!part || typeof part !== 'object') continue
          const record = part as {
            type?: unknown
            activityType?: unknown
            content?: unknown
          }
          if (
            record.type === 'activity' &&
            record.activityType === 'e2e.metric-card' &&
            isMetricSurface(record.content)
          ) {
            out.push({
              id: record.content.surfaceId,
              status: 'ready',
              document: record.content,
              issues: [],
              extra: undefined,
            })
          }
        }
      }
      return out
    },
  },
})

export function parseGenUiMode(raw: unknown): GenUiMode {
  if (raw === 'standard-ui' || raw === 'custom') return raw
  return 'a2ui'
}

export function createGenUiAdapter(mode: GenUiMode) {
  if (mode === 'standard-ui') {
    return standardUI({ adapter: standardA2ui })
  }
  if (mode === 'custom') {
    return customMetricAdapter
  }
  return a2ui()
}
