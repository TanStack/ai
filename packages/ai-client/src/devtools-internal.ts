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
