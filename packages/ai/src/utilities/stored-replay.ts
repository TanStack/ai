/** Field set on a replayed chunk the event log already holds. Not an AG-UI key. */
const STORED_REPLAY = 'tanstackStoredReplay'

/**
 * True when this chunk is the replay of one the event log already holds.
 *
 * A takeover replays the stored prefix marked this way. The chat engine must
 * see it (text and tool calls), and the live stream must not. `withSandbox`
 * drops it after recording. `pipeToRunLog` does not append it.
 */
export function isStoredReplayChunk(chunk: object): boolean {
  if (!(STORED_REPLAY in chunk)) return false
  // oxlint-disable-next-line eslint-js/no-restricted-syntax -- the flag is not an AG-UI field, so no chunk type declares it
  return (chunk as Record<string, unknown>)[STORED_REPLAY] === true
}

/** A copy of `chunk` marked as the replay of a stored chunk. */
export function asStoredReplay<TChunk extends object>(chunk: TChunk): TChunk {
  return { ...chunk, [STORED_REPLAY]: true }
}

/** A copy of `chunk` without the stored-replay mark, for a new event. */
export function withoutStoredReplay<TChunk extends object>(chunk: TChunk) {
  const copy = { ...chunk }
  Reflect.deleteProperty(copy, STORED_REPLAY)
  return copy
}
