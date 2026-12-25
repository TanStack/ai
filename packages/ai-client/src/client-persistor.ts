import type {
  ChatClientPersistence,
  ChatPersistedState,
  ChatResumeSnapshot,
  UIMessage,
} from './types'

/**
 * Encapsulates everything persistence-related for `ChatClient` so the client
 * itself stays focused on streaming and message state.
 *
 * Two responsibilities live here:
 *
 * 1. **Storage orchestration** — hydrate from `getItem(id)` on creation, save a
 *    combined `{ messages, resume? }` record via `setItem` on every change
 *    through an ordered write queue, and `removeItem(id)` on clear (or when
 *    both the transcript and resume pointer are empty). A generation counter
 *    discards stale writes when a removal or a newer conversation supersedes
 *    an in-flight async operation.
 * 2. **Clear-during-stream suppression** — when a conversation is cleared while a
 *    stream is still producing, late chunks for the cleared run(s) must not
 *    repopulate the now-empty state. The persistor tracks the cleared ids and
 *    decides, per chunk, whether the client should ignore it.
 *
 * All adapter calls are best-effort: a throwing or rejecting adapter is swallowed
 * so storage problems never break the chat.
 */
export class ChatPersistor {
  // --- storage queue state ---
  private skipNextPersist = false
  private generation = 0
  private inFlight = false
  private pendingOperation: (() => void | Promise<void>) | null = null
  private streamingThrottleActive = false
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private pendingFlush = false
  private disposed = false
  private unloadListenersAttached = false
  private readonly onPageHide = (): void => {
    this.flush()
  }
  private readonly onVisibilityChange = (): void => {
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      this.flush()
    }
  }
  // Bumped on every message change; lets an in-flight async hydration detect
  // that the message list moved on and avoid clobbering it.
  private messagesGeneration = 0
  // Latest messages + resume snapshot, written together as one combined record
  // so a full page reload restores both from a single adapter key.
  private lastMessages: Array<UIMessage> = []
  private lastResume: ChatResumeSnapshot | null = null
  // The stored value is in the 0.x format (a bare `UIMessage[]`). 1.0 does not
  // read it, and must not overwrite it either, so writes stop until a clear.
  private legacyStored = false

  constructor(
    private readonly adapter: ChatClientPersistence,
    private readonly id: string,
    private readonly applyMessages: (messages: Array<UIMessage>) => void,
    private readonly applyResume?: (
      snapshot: ChatResumeSnapshot | null,
    ) => void,
    private readonly throttleMs: number = 250,
  ) {}

  /** Persist the current state as one combined `{ messages, resume? }` record. */
  private writeState(): void {
    if (this.legacyStored) return
    const messages = [...this.lastMessages]
    // Nothing to persist (no transcript, no resume pointer): remove the key
    // rather than writing an empty `{ messages: [] }`, so a cleared
    // conversation does not leave a stale record behind.
    if (messages.length === 0 && !this.lastResume) {
      const generation = this.generation
      this.runOperation(() => {
        if (generation !== this.generation) {
          return
        }
        return this.adapter.removeItem(this.id)
      })
      return
    }
    const generation = this.generation
    const state: ChatPersistedState = {
      messages,
      ...(this.lastResume ? { resume: this.lastResume } : {}),
    }
    this.runOperation(() => {
      if (generation !== this.generation) {
        return
      }
      return this.adapter.setItem(this.id, state)
    })
  }

  // ---------------------------------------------------------------------------
  // Storage orchestration
  // ---------------------------------------------------------------------------

  /** Validate a raw `getItem` result. */
  private normalize(
    raw: ChatPersistedState | null | undefined,
  ): ChatPersistedState | undefined {
    if (Array.isArray(raw)) {
      this.legacyStored = true
      console.error(
        `[TanStack AI] The stored chat for threadId "${this.id}" is in the 0.x format (a bare message array). TanStack AI 1.0 does not read this format, so the chat starts empty and the stored value is not overwritten. Clear the chat or the stored value to start saving again.`,
      )
      return undefined
    }
    if (raw && Array.isArray(raw.messages)) return raw
    return undefined
  }

  /**
   * Synchronously read the persisted state for constructor-time hydration.
   * Returns the normalized combined record, or a promise of it for async stores.
   */
  readInitial():
    | ChatPersistedState
    | undefined
    | Promise<ChatPersistedState | undefined> {
    try {
      const raw = this.adapter.getItem(this.id)
      if (raw instanceof Promise) {
        return raw.then((value) => this.normalize(value)).catch(() => undefined)
      }
      const state = this.normalize(raw)
      if (state) {
        this.lastMessages = state.messages
        this.lastResume = state.resume ?? null
      }
      return state
    } catch {
      return undefined
    }
  }

  /**
   * Apply state from an async `getItem` once it resolves, unless the message
   * list has already changed since hydration began. Returns a promise that
   * settles (never rejects) when it is done, or `undefined` for sync state.
   */
  hydrateAsync(
    persistedState:
      | ChatPersistedState
      | undefined
      | Promise<ChatPersistedState | undefined>,
  ): Promise<void> | undefined {
    if (!(persistedState instanceof Promise)) {
      return undefined
    }

    const hydrationGeneration = this.messagesGeneration
    return persistedState
      .then((state) => {
        if (!state || this.messagesGeneration !== hydrationGeneration) {
          return
        }
        this.lastResume = state.resume ?? null
        this.lastMessages = state.messages
        this.applyMessages(state.messages)
        if (this.applyResume) {
          this.applyResume(state.resume ?? null)
        }
      })
      .catch(() => {
        // Persistence adapters are best-effort and must not break chat setup.
      })
  }

  private attachUnloadListeners(): void {
    if (this.unloadListenersAttached || this.disposed) return
    this.unloadListenersAttached = true
    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      window.addEventListener('pagehide', this.onPageHide)
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      document.addEventListener('visibilitychange', this.onVisibilityChange)
    }
  }

  private detachUnloadListeners(): void {
    if (!this.unloadListenersAttached) return
    this.unloadListenersAttached = false
    if (
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('pagehide', this.onPageHide)
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
    }
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
  }

  private scheduleFlush(): void {
    this.pendingFlush = true
    if (this.flushTimer !== null) return
    this.attachUnloadListeners()
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush()
    }, this.throttleMs)
  }

  /**
   * Toggle streaming throttle mode. Turning throttling off flushes any
   * pending write immediately so terminal states reach storage at once.
   */
  setStreaming(active: boolean): void {
    this.streamingThrottleActive = active
    if (!active) {
      this.flush()
    }
  }

  /** Flush any deferred message write immediately. */
  flush(): void {
    this.clearFlushTimer()
    if (!this.pendingFlush) return
    this.pendingFlush = false
    this.writeState()
  }

  /** Flush pending writes and detach unload listeners. */
  dispose(): void {
    this.disposed = true
    this.streamingThrottleActive = false
    this.flush()
    this.detachUnloadListeners()
  }

  /**
   * Record a message-list change and queue a combined write for it. Skips a
   * single write after {@link beginClear} so the clear's empty snapshot isn't
   * persisted between `clearMessages()` and {@link remove}.
   */
  notifyMessagesChanged(messages: Array<UIMessage>): void {
    this.messagesGeneration++
    this.lastMessages = messages
    if (this.skipNextPersist) {
      this.skipNextPersist = false
      return
    }
    if (this.streamingThrottleActive && !this.disposed && this.throttleMs > 0) {
      this.scheduleFlush()
      return
    }
    this.clearFlushTimer()
    this.pendingFlush = false
    this.writeState()
  }

  /**
   * Record the current resume snapshot (which run to rejoin / which interrupts
   * are pending) and persist it alongside the messages. Pass `null` to clear it
   * once the run reaches a non-interrupt terminal.
   */
  persistResumeSnapshot(snapshot: ChatResumeSnapshot | null): void {
    if (snapshot === null && this.lastResume === null) {
      return
    }
    this.lastResume = snapshot
    if (this.skipNextPersist) {
      return
    }
    this.clearFlushTimer()
    this.pendingFlush = false
    this.writeState()
  }

  /** Remove the persisted conversation. Invalidates any queued writes. */
  remove(): void {
    this.clearFlushTimer()
    this.pendingFlush = false
    this.streamingThrottleActive = false
    this.legacyStored = false
    this.lastMessages = []
    this.lastResume = null
    const generation = ++this.generation
    this.runOperation(() => {
      if (generation !== this.generation) {
        return
      }
      return this.adapter.removeItem(this.id)
    })
  }

  private runOperation(operation: () => void | Promise<void>): void {
    if (this.inFlight) {
      // Single-slot coalescing: replace any waiting write with the latest one.
      this.pendingOperation = operation
      return
    }

    this.executeOperation(operation)
  }

  private executeOperation(operation: () => void | Promise<void>): void {
    let next: (() => void | Promise<void>) | null = operation
    while (next) {
      const current = next
      next = null
      try {
        const result = current()
        if (result instanceof Promise) {
          this.inFlight = true
          void result
            .catch(() => {
              // Persistence adapters are best-effort and must not break chat updates.
            })
            .finally(() => {
              this.inFlight = false
              const queued = this.pendingOperation
              this.pendingOperation = null
              if (queued) {
                this.executeOperation(queued)
              }
            })
          return
        }
      } catch {
        // Persistence adapters are best-effort and must not break chat updates.
      }
      if (this.pendingOperation) {
        next = this.pendingOperation
        this.pendingOperation = null
      }
    }
  }

  /** Mark that the next persisted message change (the clear itself) is skipped. */
  beginClear(): void {
    this.skipNextPersist = true
  }
}
