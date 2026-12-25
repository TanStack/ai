import { describe, expect, it } from 'vitest'
import { ClearedStreamTracker } from '../src/cleared-stream-tracker'
import type { StreamChunk } from '@tanstack/ai/client'

describe('ClearedStreamTracker', () => {
  it.each([
    { type: 'TEXT_MESSAGE_START', messageId: 'late-msg', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CHUNK', messageId: 'late-msg', delta: 'hi' },
    { type: 'TOOL_CALL_CHUNK', toolCallId: 'tc-late', toolCallName: 'x' },
  ])('ignores a runless $type from a run cleared mid-stream', (fields) => {
    const tracker = new ClearedStreamTracker()
    tracker.onRunStarted('run-1')
    tracker.snapshotClear({
      messages: [],
      activeRunIds: new Set(['run-1']),
      currentRunId: 'run-1',
    })

    expect(
      tracker.shouldIgnoreChunk({
        ...fields,
        timestamp: Date.now(),
      } as StreamChunk),
    ).toBe(true)
  })

  it('applies chunks of a run that started after the clear, even with an id of an ignored run', () => {
    const tracker = new ClearedStreamTracker()
    tracker.onRunStarted('run-old')
    tracker.snapshotClear({
      messages: [],
      activeRunIds: new Set(['run-old']),
      currentRunId: 'run-old',
    })
    tracker.onRunStarted('run-new')

    const delta = (runId: string) =>
      ({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-1',
        delta: 'x',
        runId,
        timestamp: Date.now(),
      }) as StreamChunk

    expect(tracker.shouldIgnoreChunk(delta('run-old'))).toBe(true)
    expect(tracker.shouldIgnoreChunk(delta('run-new'))).toBe(false)
  })

  it('ignores a cleared message of a run that started before the clear', () => {
    const tracker = new ClearedStreamTracker()
    // stop() resets the active runs before clear() takes its snapshot.
    tracker.onRunStarted('run-stopped')
    tracker.resetActiveRuns()
    tracker.snapshotClear({
      messages: [{ id: 'msg-1', role: 'assistant', parts: [] }],
      activeRunIds: new Set(),
      currentRunId: null,
    })

    expect(
      tracker.shouldIgnoreChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-1',
        delta: 'x',
        runId: 'run-stopped',
        timestamp: Date.now(),
      } as StreamChunk),
    ).toBe(true)
  })

  it('keeps ignoring a cleared message after the run settles', () => {
    const tracker = new ClearedStreamTracker()
    tracker.snapshotClear({
      messages: [{ id: 'msg-1', role: 'assistant', parts: [] }],
      activeRunIds: new Set(['run-1']),
      currentRunId: 'run-1',
    })
    tracker.shouldIgnoreChunk({
      type: 'TEXT_MESSAGE_CONTENT',
      messageId: 'msg-1',
      delta: 'x',
      runId: 'run-1',
      timestamp: Date.now(),
    } as StreamChunk)
    tracker.onRunSettled('run-1')

    expect(
      tracker.shouldIgnoreChunk({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: 'msg-1',
        delta: 'y',
        timestamp: Date.now(),
      } as StreamChunk),
    ).toBe(true)
  })
})
