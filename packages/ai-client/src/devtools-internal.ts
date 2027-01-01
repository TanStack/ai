import type { MCPServerSnapshot } from '@tanstack/ai-event-client'

// A tool can emit its own event named mcp:state. Only the tagged payload
// belongs to the devtools, including when the bridge is a no-op.
export function isMcpSnapshot(
  value: unknown,
): value is { runId: string; servers: Array<MCPServerSnapshot> } {
  return (
    !!value &&
    typeof value === 'object' &&
    'type' in value &&
    value.type === 'tanstack.ai.mcp' &&
    'runId' in value &&
    typeof value.runId === 'string' &&
    'servers' in value &&
    Array.isArray(value.servers)
  )
}

const streamingSnapshotSchedulers = new WeakMap<object, () => void>()

export function registerStreamingSnapshotScheduler(
  bridge: object,
  schedule: () => void,
): void {
  streamingSnapshotSchedulers.set(bridge, schedule)
}

export function scheduleStreamingSnapshot(bridge: object): void {
  streamingSnapshotSchedulers.get(bridge)?.()
}
