import { convertSchemaToJsonSchema } from '@tanstack/ai/client'
import {
  createAtom,
  freezeSnapshotMessages,
  notifyListeners,
  subscribeAtom,
} from './snapshot-atom'
import type { Atom } from './snapshot-atom'
import type {
  AnyClientTool,
  AudioVisualization,
  RealtimeConnection,
  RealtimeMessage,
  RealtimeMode,
  RealtimeRelayAdapter,
  RealtimeSessionConfig,
  RealtimeStatus,
  RealtimeToken,
} from '@tanstack/ai/client'
import type {
  RealtimeClientOptions,
  RealtimeClientState,
  RealtimeStateChangeCallback,
} from './realtime-types'

// Token refresh buffer - refresh 1 minute before expiry
const TOKEN_REFRESH_BUFFER_MS = 60_000

type RealtimeRelayClientOptions = Extract<
  RealtimeClientOptions,
  { adapter: RealtimeRelayAdapter }
>

/** True when the options use a relay adapter (with `createSession`, no token). */
function isRelayOptions(
  options: RealtimeClientOptions,
): options is RealtimeRelayClientOptions {
  return 'kind' in options.adapter && options.adapter.kind === 'relay'
}

/**
 * Client for managing realtime voice conversations.
 *
 * Handles connection lifecycle, audio I/O, message state,
 * and tool execution for realtime voice-to-voice AI interactions.
 *
 * @example
 * ```typescript
 * import { RealtimeClient } from '@tanstack/ai-client'
 * import { openaiRealtime } from '@tanstack/ai-openai'
 *
 * const client = new RealtimeClient({
 *   getToken: () => fetch('/api/realtime-token').then(r => r.json()),
 *   adapter: openaiRealtime(),
 *   tools: [myTool.client(handler)],
 *   onMessage: (msg) => console.log('Message:', msg),
 * })
 *
 * await client.connect()
 * ```
 */
export class RealtimeClient {
  private readonly options: RealtimeClientOptions
  private connection: RealtimeConnection | null = null
  /** Aborts the `adapter.connect()` setup when `disconnect()` runs. */
  private connectAbort: AbortController | null = null
  /** Bumps on start or stop, so a late microphone grant cannot mark listening. */
  private captureEpoch = 0
  /** True during disconnect(), so the adapter idle event does not notify twice. */
  private endingLocally = false
  private token: RealtimeToken | null = null
  /** Changes from updateSession() after the relay offer left, before connect ends. */
  private relaySetupChanges: Partial<RealtimeSessionConfig> | null = null
  private tokenRefreshTimeout: ReturnType<typeof setTimeout> | null = null
  private readonly clientTools: Map<string, AnyClientTool>
  private readonly stateChangeCallbacks: Set<RealtimeStateChangeCallback> =
    new Set()
  private unsubscribers: Array<() => void> = []
  // Declared before `snapshotAtom`, whose initializer reads it.
  private readonly frozenMessages = new WeakMap<object, object>()

  private state: RealtimeClientState = {
    status: 'idle',
    mode: 'idle',
    messages: [],
    pendingUserTranscript: null,
    pendingAssistantTranscript: null,
    error: null,
  }
  private readonly snapshotAtom: Atom<RealtimeClientState> = createAtom(
    this.buildSnapshot(),
  )

  constructor(options: RealtimeClientOptions) {
    this.options = {
      autoPlayback: true,
      autoCapture: true,
      vadMode: 'server',
      ...options,
    }

    // Build client tools map
    this.clientTools = new Map()
    if (options.tools) {
      for (const tool of options.tools) {
        this.clientTools.set(tool.name, tool)
      }
    }
  }

  // ============================================================================
  // Connection Lifecycle
  // ============================================================================

  /**
   * Connect to the realtime session.
   * A token adapter fetches a token first. A relay adapter sends its offer
   * and the session config to your server through `createSession`.
   */
  async connect(): Promise<void> {
    if (this.state.status === 'connected') {
      return
    }
    // A remote close can leave the peer up. Drop it before a new connect.
    if (this.connection && this.state.status === 'idle') {
      const stale = this.connection
      this.connection = null
      await stale.disconnect().catch(() => {})
      this.options.onDisconnect?.()
    }

    this.updateState({
      status: 'connecting',
      error: null,
    })
    // A new connect() owns the setup. Stop the setup of an earlier one.
    this.connectAbort?.abort()
    const connectAbort = (this.connectAbort = new AbortController())

    try {
      // Pass tools for providers like ElevenLabs that need them at connect time
      const toolsList =
        this.clientTools.size > 0
          ? Array.from(this.clientTools.values())
          : undefined
      const options = this.options
      const isRelay = isRelayOptions(options)
      const autoCapture = options.autoCapture === true

      let connection: RealtimeConnection
      if (isRelay) {
        // The session config goes to the server with the offer. There is no token.
        connection = await options.adapter.connect(
          (offer) => {
            const config = this.buildSessionConfig() ?? {}
            // From here, updateSession() changes go to the session after
            // connect, because the server already has this config.
            this.relaySetupChanges = {}
            return options.createSession(
              { sdp: offer.sdp, config },
              connectAbort.signal,
            )
          },
          toolsList,
          { abortSignal: connectAbort.signal, autoCapture },
        )
      } else {
        const token = await options.getToken()
        connectAbort.signal.throwIfAborted()
        this.token = token
        this.scheduleTokenRefresh()
        connection = await options.adapter.connect(token, toolsList, {
          abortSignal: connectAbort.signal,
          autoCapture,
        })
      }
      if (connectAbort.signal.aborted) {
        // A failed close of a connection that was never used is not an
        // error of the client.
        await connection.disconnect().catch(() => {})
        connectAbort.signal.throwIfAborted()
      }
      this.connection = connection

      // A relay session got its config at start. Send the changes made during
      // setup now, before a subscriber can call updateSession() again.
      if (isRelay) {
        const changes = this.relaySetupChanges
        this.relaySetupChanges = null
        if (changes && Object.keys(changes).length > 0) {
          connection.updateSession(changes)
        }
      }

      // A new session starts here. Clear the last transcript before events
      // flow, so a greeting that arrives while audio capture starts is kept.
      // A connect that fails before this point keeps the last transcript.
      this.updateState({
        messages: [],
        pendingUserTranscript: null,
        pendingAssistantTranscript: null,
      })

      // Subscribe to connection events
      this.subscribeToConnectionEvents()

      // Auto-configure session with client-provided settings
      if (!isRelay) this.applySessionConfig()

      // Start audio capture if configured
      if (autoCapture) {
        await connection.startAudioCapture()
        if (connectAbort.signal.aborted) {
          // A later connect() replaced this connection: close it. After
          // disconnect(), `this.connection` is null and it is closed already.
          if (this.connection && this.connection !== connection) {
            // A failed close of the replaced connection is not an
            // error of the live session.
            await connection.disconnect().catch(() => {})
          }
          connectAbort.signal.throwIfAborted()
        }
      }

      this.updateState({
        status: 'connected',
        mode: 'listening',
      })
      this.options.onConnect?.()
    } catch (error) {
      // A newer connect() owns the setup changes now: keep them.
      if (this.connectAbort === connectAbort) this.relaySetupChanges = null
      const err = error instanceof Error ? error : new Error(String(error))
      // `disconnect()` cancelled this connect: the state is already idle.
      if (connectAbort.signal.aborted) throw err
      this.updateState({ status: 'error', error: err })
      this.options.onError?.(err)
      throw err
    }
  }

  /**
   * Disconnect from the realtime session.
   */
  async disconnect(): Promise<void> {
    this.endingLocally = true
    try {
      this.connectAbort?.abort()
      if (this.tokenRefreshTimeout) {
        clearTimeout(this.tokenRefreshTimeout)
        this.tokenRefreshTimeout = null
      }

      // Unsubscribe from all events
      for (const unsub of this.unsubscribers) {
        unsub()
      }
      this.unsubscribers = []

      if (this.connection) {
        await this.connection.disconnect()
        this.connection = null
      }

      this.token = null
      this.updateState({
        status: 'idle',
        mode: 'idle',
        pendingUserTranscript: null,
        pendingAssistantTranscript: null,
      })
      this.options.onDisconnect?.()
    } finally {
      this.endingLocally = false
    }
  }

  // ============================================================================
  // Voice Control
  // ============================================================================

  /**
   * Start listening for voice input.
   * Only needed when vadMode is 'manual'.
   */
  startListening(): void {
    const connection = this.connection
    if (!connection || this.state.status !== 'connected') {
      return
    }
    const epoch = ++this.captureEpoch
    void connection.startAudioCapture().then(
      () => {
        if (this.connection !== connection || this.captureEpoch !== epoch)
          return
        this.updateState({ mode: 'listening' })
      },
      (error: unknown) => {
        if (this.connection !== connection || this.captureEpoch !== epoch)
          return
        const err = error instanceof Error ? error : new Error(String(error))
        this.updateState({ mode: 'idle', error: err })
        this.options.onError?.(err)
      },
    )
  }

  /**
   * Stop listening for voice input.
   * Only needed when vadMode is 'manual'.
   */
  stopListening(): void {
    if (!this.connection) {
      return
    }
    this.captureEpoch++
    this.connection.stopAudioCapture()
    this.updateState({ mode: 'idle' })
  }

  /**
   * Interrupt the current assistant response.
   */
  interrupt(): void {
    if (!this.connection) {
      return
    }
    this.connection.interrupt()
    this.updateState({ pendingAssistantTranscript: null })
  }

  // ============================================================================
  // Text Input
  // ============================================================================

  /**
   * Send a text message instead of voice.
   */
  sendText(text: string): void {
    if (!this.connection || this.state.status !== 'connected') {
      return
    }

    // Add user message
    const userMessage: RealtimeMessage = {
      id: this.generateId(),
      role: 'user',
      timestamp: Date.now(),
      parts: [{ type: 'text', content: text }],
    }
    this.addMessage(userMessage)

    // Send to provider
    this.connection.sendText(text)
  }

  /**
   * Send an image to the conversation.
   * @param imageData - Base64-encoded image data or a URL
   * @param mimeType - MIME type of the image (e.g., 'image/png', 'image/jpeg')
   */
  sendImage(imageData: string, mimeType: string): void {
    if (!this.connection || this.state.status !== 'connected') {
      return
    }

    // Add user message with image part
    const userMessage: RealtimeMessage = {
      id: this.generateId(),
      role: 'user',
      timestamp: Date.now(),
      parts: [{ type: 'image', data: imageData, mimeType }],
    }
    this.addMessage(userMessage)

    // Send to provider
    this.connection.sendImage(imageData, mimeType)
  }

  // ============================================================================
  // State Access
  // ============================================================================

  /** Get current connection status */
  get status(): RealtimeStatus {
    return this.state.status
  }

  /** Get current mode */
  get mode(): RealtimeMode {
    return this.state.mode
  }

  /** Get conversation messages */
  get messages(): ReadonlyArray<RealtimeMessage> {
    return this.state.messages
  }

  /** Get current error, if any */
  get error(): Error | null {
    return this.state.error
  }

  /** Get pending user transcript (while user is speaking) */
  get pendingUserTranscript(): string | null {
    return this.state.pendingUserTranscript
  }

  /** Get pending assistant transcript (while assistant is speaking) */
  get pendingAssistantTranscript(): string | null {
    return this.state.pendingAssistantTranscript
  }

  /** Get audio visualization data */
  get audio(): AudioVisualization | null {
    return this.connection?.getAudioVisualization() ?? null
  }

  /**
   * Update the session configuration.
   * This applies changes to the active connection and persists them for future reconnections.
   */
  updateSession(config: Partial<RealtimeSessionConfig>): void {
    // Persist type-compatible fields so future (re)connections use the updated
    // config. `tools` is intentionally excluded: a session's tool configs are
    // serialized descriptors, whereas `options.tools` holds executable client
    // tools tracked separately via `clientTools`.
    const o = this.options
    if (config.instructions !== undefined) o.instructions = config.instructions
    if (config.voice !== undefined) o.voice = config.voice
    if (config.vadMode !== undefined) o.vadMode = config.vadMode
    if (config.outputModalities !== undefined) {
      o.outputModalities = config.outputModalities
    }
    if (config.temperature !== undefined) o.temperature = config.temperature
    if (config.maxOutputTokens !== undefined) {
      o.maxOutputTokens = config.maxOutputTokens
    }
    if (config.semanticEagerness !== undefined) {
      o.semanticEagerness = config.semanticEagerness
    }
    if (config.providerOptions !== undefined) {
      o.providerOptions = config.providerOptions
    }

    if (!this.connection) {
      // A relay offer is already on its way: send this change after connect.
      if (this.relaySetupChanges) Object.assign(this.relaySetupChanges, config)
      return
    }
    // A relay session fixes most of its config at start, so it gets only the
    // fields that the caller changed.
    if (isRelayOptions(this.options)) {
      this.connection.updateSession(config)
    } else {
      this.applySessionConfig()
    }
  }

  // ============================================================================
  // State Subscription
  // ============================================================================

  /**
   * Subscribe to state changes.
   * @returns Unsubscribe function
   */
  onStateChange(callback: RealtimeStateChangeCallback): () => void {
    this.stateChangeCallbacks.add(callback)
    return () => {
      this.stateChangeCallbacks.delete(callback)
    }
  }

  /**
   * Subscribe to UI snapshot changes. Does not fire with the current value;
   * read {@link getSnapshot} first.
   */
  subscribe = (listener: () => void): (() => void) =>
    subscribeAtom(this.snapshotAtom, listener)

  /** Current UI snapshot. */
  getSnapshot = (): RealtimeClientState => this.snapshotAtom.get()

  // ============================================================================
  // Cleanup
  // ============================================================================

  /**
   * Clean up resources.
   * Call this when disposing of the client.
   */
  destroy(): void {
    void this.disconnect()
    this.stateChangeCallbacks.clear()
  }

  // ============================================================================
  // Private Methods
  // ============================================================================

  private updateState(updates: Partial<RealtimeClientState>): void {
    const changed = Object.keys(updates).some((key) => {
      const stateKey = key as keyof RealtimeClientState
      return !Object.is(this.state[stateKey], updates[stateKey])
    })
    if (!changed) return
    const messagesChanged =
      'messages' in updates && updates.messages !== this.state.messages
    this.state = { ...this.state, ...updates }
    // A transcript or mode update keeps the same `messages` array, so UI
    // memo keyed on it does not run again for every transcript token.
    const snapshot = messagesChanged
      ? this.buildSnapshot()
      : Object.freeze({
          ...this.state,
          messages: this.snapshotAtom.get().messages,
        })
    this.snapshotAtom.set(snapshot)

    notifyListeners(this.stateChangeCallbacks, snapshot)

    // Notify specific callbacks
    if ('status' in updates && updates.status !== undefined) {
      this.options.onStatusChange?.(updates.status)
    }
    if ('mode' in updates && updates.mode !== undefined) {
      this.options.onModeChange?.(updates.mode)
    }
  }

  private buildSnapshot(): RealtimeClientState {
    return Object.freeze({
      ...this.state,
      messages: freezeSnapshotMessages(
        this.frozenMessages,
        this.state.messages,
      ),
    })
  }

  private addMessage(message: RealtimeMessage): void {
    this.updateState({
      messages: [...this.state.messages, message],
    })
    this.options.onMessage?.(message)
  }

  private scheduleTokenRefresh(): void {
    if (!this.token) return
    // A connect() that replaced an earlier one must not leave its timer.
    if (this.tokenRefreshTimeout) clearTimeout(this.tokenRefreshTimeout)

    const timeUntilExpiry = this.token.expiresAt - Date.now()
    const refreshIn = Math.max(0, timeUntilExpiry - TOKEN_REFRESH_BUFFER_MS)

    this.tokenRefreshTimeout = setTimeout(() => {
      void this.refreshToken()
    }, refreshIn)
  }

  private async refreshToken(): Promise<void> {
    const options = this.options
    // Relay sessions have no token to refresh.
    if (isRelayOptions(options)) return
    const connectSignal = this.connectAbort?.signal
    try {
      const token = await options.getToken()
      // disconnect() ran during the refresh: do not re-arm the timer.
      if (connectSignal?.aborted) return
      this.token = token
      this.scheduleTokenRefresh()
      this.connection?.updateToken?.(this.token)
      // Note: Some providers may require reconnection with new token
      // This is handled by the adapter implementation
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      this.updateState({ error: err })
      this.options.onError?.(err)
    }
  }

  private subscribeToConnectionEvents(): void {
    const connection = this.connection
    if (!connection) return
    // A later connect() can replace this connection. Its late events (such as
    // `idle` from its disconnect) must not change the live session.
    const on: RealtimeConnection['on'] = (event, handler) =>
      connection.on(event, (payload) => {
        if (this.connection === connection) handler(payload)
      })

    // Status changes
    this.unsubscribers.push(
      on('status_change', ({ status }) => {
        if (status === 'idle' && !this.endingLocally) {
          this.connection = null
          this.token = null
          if (this.tokenRefreshTimeout) {
            clearTimeout(this.tokenRefreshTimeout)
            this.tokenRefreshTimeout = null
          }
          for (const unsub of this.unsubscribers) unsub()
          this.unsubscribers = []
          this.updateState({ status })
          this.options.onDisconnect?.()
          return
        }
        this.updateState({ status })
      }),
    )

    // Mode changes
    this.unsubscribers.push(
      on('mode_change', ({ mode }) => {
        this.updateState({ mode })
      }),
    )

    // Transcripts (streaming)
    // User transcripts are added as messages when final (no separate message_complete for user input)
    // Assistant transcripts are streamed, final message comes via message_complete
    this.unsubscribers.push(
      on('transcript', ({ role, transcript, isFinal }) => {
        if (role === 'user') {
          this.updateState({
            pendingUserTranscript: isFinal ? null : transcript,
          })
          // Add user message when transcript is finalized
          if (isFinal && transcript) {
            this.addMessage({
              id: this.generateId(),
              role: 'user',
              timestamp: Date.now(),
              parts: [{ type: 'audio', transcript, durationMs: 0 }],
            })
          }
        } else {
          // Assistant transcripts - just update pending, message_complete handles final
          this.updateState({
            pendingAssistantTranscript: isFinal ? null : transcript,
          })
        }
      }),
    )

    // Tool calls
    this.unsubscribers.push(
      on('tool_call', ({ toolCallId, toolName, input }) => {
        if (!toolCallId) {
          console.error(
            '[RealtimeClient] tool_call missing toolCallId',
            toolName,
          )
          return
        }
        // The result goes to the session that asked for it. After a
        // reconnect or a disconnect that session is gone: send nothing.
        const sendResult = (result: string) => {
          if (this.connection === connection) {
            connection.sendToolResult(toolCallId, result)
          }
        }
        const tool = this.clientTools.get(toolName)
        const execute = tool?.execute
        if (execute) {
          void (async () => {
            try {
              const output = await execute(input)
              sendResult(
                typeof output === 'string'
                  ? output
                  : JSON.stringify(output ?? null),
              )
            } catch (error) {
              const errMsg =
                error instanceof Error ? error.message : String(error)
              sendResult(JSON.stringify({ error: errMsg }))
            }
          })()
        } else {
          sendResult(
            JSON.stringify({
              error: `Unknown or non-executable tool: ${String(toolName)}`,
            }),
          )
        }
      }),
    )

    // Message complete
    this.unsubscribers.push(
      on('message_complete', ({ message }) => {
        // Replace pending message with final version if needed
        const existingIndex = this.state.messages.findIndex(
          (m) => m.id === message.id,
        )
        if (existingIndex >= 0) {
          const newMessages = [...this.state.messages]
          newMessages[existingIndex] = message
          this.updateState({ messages: newMessages })
        } else {
          this.addMessage(message)
        }
      }),
    )

    // Interruption
    this.unsubscribers.push(
      on('interrupted', ({ messageId }) => {
        if (messageId) {
          const newMessages = this.state.messages.map((m) =>
            m.id === messageId ? { ...m, interrupted: true } : m,
          )
          this.updateState({
            messages: newMessages,
            mode: 'listening',
            pendingAssistantTranscript: null,
          })
        } else {
          this.updateState({
            mode: 'listening',
            pendingAssistantTranscript: null,
          })
        }
        this.options.onInterrupted?.()
      }),
    )

    // Errors
    this.unsubscribers.push(
      on('error', ({ error }) => {
        this.updateState({ error })
        this.options.onError?.(error)
      }),
    )

    this.unsubscribers.push(
      on('go_away', ({ timeLeft }) => {
        this.options.onGoAway?.(timeLeft)
      }),
    )

    this.unsubscribers.push(
      on('usage', (usage) => {
        this.options.onUsage?.(usage)
      }),
    )
  }

  private applySessionConfig(): void {
    if (!this.connection) return
    const config = this.buildSessionConfig()
    if (config) this.connection.updateSession(config)
  }

  /** The session config from the client options, or null when there is none. */
  private buildSessionConfig(): RealtimeSessionConfig | null {
    const {
      instructions,
      voice,
      vadMode,
      tools,
      outputModalities,
      temperature,
      maxOutputTokens,
      semanticEagerness,
      providerOptions,
    } = this.options
    const hasConfig =
      instructions ||
      voice ||
      vadMode ||
      (tools && tools.length > 0) ||
      outputModalities ||
      temperature !== undefined ||
      maxOutputTokens !== undefined ||
      semanticEagerness ||
      providerOptions
    if (!hasConfig) return null

    // `RealtimeToolConfig.inputSchema`/`outputSchema` are `Record<string, any>`
    // (no `undefined` under `exactOptionalPropertyTypes`). Conditionally spread
    // each so we don't pass `undefined` when the tool has no such schema.
    const toolsConfig = tools
      ? Array.from(this.clientTools.values()).map((t) => {
          const inputSchema = t.inputSchema
            ? convertSchemaToJsonSchema(t.inputSchema)
            : undefined
          const outputSchema = t.outputSchema
            ? convertSchemaToJsonSchema(t.outputSchema)
            : undefined
          return {
            name: t.name,
            description: t.description,
            ...(inputSchema ? { inputSchema } : {}),
            ...(outputSchema ? { outputSchema } : {}),
          }
        })
      : undefined

    // `RealtimeSessionConfig` declares each field as `field?: T` (no
    // `undefined`). Spread each one conditionally so we don't violate
    // `exactOptionalPropertyTypes` when the source is `T | undefined`.
    return {
      ...(instructions !== undefined ? { instructions } : {}),
      ...(voice !== undefined ? { voice } : {}),
      ...(vadMode !== undefined ? { vadMode } : {}),
      ...(toolsConfig !== undefined ? { tools: toolsConfig } : {}),
      ...(outputModalities !== undefined ? { outputModalities } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(semanticEagerness !== undefined ? { semanticEagerness } : {}),
      ...(providerOptions !== undefined ? { providerOptions } : {}),
    }
  }

  private generateId(): string {
    return `msg-${Date.now()}-${Math.random().toString(36).substring(7)}`
  }
}
