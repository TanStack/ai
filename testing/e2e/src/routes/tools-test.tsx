import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import { modelMessagesToUIMessages, toolDefinition } from '@tanstack/ai'
import { z } from 'zod'
import type { ModelMessage, ToolCallPart } from '@tanstack/ai'
import type { UIMessage } from '@tanstack/ai-react'
import { parseAimockPort } from '@/lib/devtools-test'
import { SCENARIO_LIST, STOP_CLIENT_TOOL_MESSAGE } from '@/lib/tools-test-tools'

/**
 * Event log entry for tracking tool execution flow
 */
interface ToolEvent {
  timestamp: number
  type:
    | 'execution-start'
    | 'execution-aborted'
    | 'execution-complete'
    | 'approval-granted'
    | 'approval-denied'
    | 'error'
    | 'custom-event'
  toolName: string
  toolCallId?: string
  details?: string
}

type ClientRuntimeContext = {
  userId: string
  tenantId: string
  source: string
}

const clientRuntimeContext: ClientRuntimeContext = {
  userId: 'client-user-context',
  tenantId: 'client-tenant-context',
  source: 'client-local',
}

/**
 * Client-side tool definitions with execute functions
 * These track execution for testing purposes
 */
function createTrackedTools(
  addEvent: (event: Omit<ToolEvent, 'timestamp'>) => void,
) {
  const readClientContextTool = toolDefinition({
    name: 'read_client_context',
    description: 'Read the typed runtime context provided by the client',
    inputSchema: z.object({}),
    outputSchema: z.object({
      userId: z.string(),
      tenantId: z.string(),
      source: z.string(),
    }),
  }).client<ClientRuntimeContext>(async (_args, context) => {
    addEvent({
      type: 'execution-start',
      toolName: 'read_client_context',
      details: context.context.userId,
    })

    addEvent({
      type: 'execution-complete',
      toolName: 'read_client_context',
      details: `${context.context.userId}/${context.context.tenantId}`,
    })

    return {
      userId: context.context.userId,
      tenantId: context.context.tenantId,
      source: context.context.source,
    }
  })

  const showNotificationTool = toolDefinition({
    name: 'show_notification',
    description: 'Show a notification to the user',
    inputSchema: z.object({
      message: z.string(),
      type: z.enum(['info', 'warning', 'error']),
    }),
    outputSchema: z.object({
      displayed: z.boolean(),
      timestamp: z.number(),
    }),
  }).client(async (args, ctx) => {
    if (args.message === STOP_CLIENT_TOOL_MESSAGE) {
      ctx?.abortSignal?.addEventListener(
        'abort',
        () => {
          addEvent({ type: 'execution-aborted', toolName: 'show_notification' })
        },
        { once: true },
      )
    }
    addEvent({
      type: 'execution-start',
      toolName: 'show_notification',
      details: args.message,
    })

    await new Promise((resolve) =>
      setTimeout(
        resolve,
        args.message === STOP_CLIENT_TOOL_MESSAGE ? 1000 : 50,
      ),
    )

    addEvent({
      type: 'execution-complete',
      toolName: 'show_notification',
      details: args.message,
    })

    return {
      displayed: true,
      timestamp: Date.now(),
    }
  })

  const displayChartTool = toolDefinition({
    name: 'display_chart',
    description: 'Display a chart on the screen',
    inputSchema: z.object({
      type: z.enum(['bar', 'line', 'pie']),
      data: z.array(z.number()),
    }),
    outputSchema: z.object({
      rendered: z.boolean(),
      chartId: z.string(),
    }),
  }).client(async (args) => {
    addEvent({
      type: 'execution-start',
      toolName: 'display_chart',
      details: args.type,
    })

    // Simulate async work
    await new Promise((r) => setTimeout(r, 50))

    addEvent({
      type: 'execution-complete',
      toolName: 'display_chart',
      details: args.type,
    })

    return {
      rendered: true,
      chartId: `chart-${Date.now()}`,
    }
  })

  const failClientTool = toolDefinition({
    name: 'fail_client_tool',
    description: 'Fail while executing in the client',
    inputSchema: z.object({}),
    outputSchema: z.object({ completed: z.boolean() }),
  }).client(async () => {
    addEvent({
      type: 'execution-start',
      toolName: 'fail_client_tool',
    })
    throw new Error('Client tool failed')
  })

  // Client-side stub for the server `delete_file` approval tool. Must be
  // registered with `needsApproval: true` so InterruptManager hydrates the
  // pause as `kind: 'tool-approval'` (matching schema hashes) instead of
  // falling through to generic — otherwise Approve/Deny look up
  // `kind === 'tool-approval'` and silently no-op.
  const deleteFileApprovalTool = toolDefinition({
    name: 'delete_file',
    description: 'Delete a file (requires approval)',
    inputSchema: z.object({
      path: z.string(),
    }),
    needsApproval: true,
  }).client()

  return [
    readClientContextTool,
    showNotificationTool,
    displayChartTool,
    failClientTool,
    deleteFileApprovalTool,
  ]
}

function createHistoryFixtureMessages(historyFixture?: string) {
  if (historyFixture !== 'server-tool-result') {
    return []
  }

  const modelMessages: Array<ModelMessage> = [
    {
      role: 'assistant',
      content: 'Let me check the weather.',
      toolCalls: [
        {
          id: 'history-tc-1',
          type: 'function',
          function: {
            name: 'getWeather',
            arguments: '{"city":"NYC"}',
          },
        },
      ],
    },
    {
      role: 'tool',
      content: '{"temp":72,"condition":"sunny"}',
      toolCallId: 'history-tc-1',
    },
  ]

  return modelMessagesToUIMessages(modelMessages)
}

function ToolsTestPage() {
  const {
    testId,
    aimockPort,
    historyFixture,
    scenario: initialScenario,
  } = Route.useSearch()
  const [scenario, setScenario] = useState(initialScenario || 'text-only')
  const [toolEvents, setToolEvents] = useState<Array<ToolEvent>>([])
  const [testStartTime, setTestStartTime] = useState<number | null>(null)
  const [testComplete, setTestComplete] = useState(false)

  // Track approvals we've responded to (to avoid duplicate responses)
  const respondedApprovals = useRef<Set<string>>(new Set())

  // Create event logger
  const addEvent = useCallback((event: Omit<ToolEvent, 'timestamp'>) => {
    setToolEvents((prev) => [...prev, { ...event, timestamp: Date.now() }])
  }, [])

  // Create tracked tools (memoized since addEvent is stable)
  const clientTools = useRef(createTrackedTools(addEvent)).current
  // The fixture intentionally carries a `getWeather` tool call that isn't part
  // of `clientTools`, so the generic message type can't be narrowed to the
  // client-tool union — cast to the message type `useChat` infers from `tools`.
  const initialMessages = useMemo(
    () =>
      createHistoryFixtureMessages(historyFixture) as Array<
        UIMessage<typeof clientTools>
      >,
    [historyFixture],
  )

  const { messages, sendMessage, isLoading, stop, clear, interrupts, error } =
    useChat({
      // Include scenario in ID so client is recreated when scenario changes
      threadId: `tools-test-${scenario}-${historyFixture || 'empty'}`,
      connection: fetchServerSentEvents('/api/tools-test'),
      // History fixtures are untyped model-message replays; cast to the typed
      // message shape so they don't fight the concrete `tools` tuple inference.
      initialMessages: initialMessages,
      forwardedProps: {
        scenario,
        testId,
        aimockPort,
        ...(scenario === 'client-server-context'
          ? { runtimeUserId: 'client-forwarded-user-context' }
          : {}),
      },
      context: clientRuntimeContext,
      tools: clientTools,
      onFinish: () => {
        setTestComplete(true)
      },
      onCustomEvent: (eventType: string, data: unknown) => {
        addEvent({
          type: 'custom-event',
          toolName: eventType,
          details: JSON.stringify(data),
        })
      },
    })

  // Track when test completes (all tool calls are complete and not loading)
  useEffect(() => {
    if (!isLoading && testStartTime && messages.length > 1) {
      // Get all tool results (for server tools)
      const resultIds = new Set(
        messages.flatMap((msg) =>
          msg.parts
            .filter((p) => p.type === 'tool-result')
            .map((p) => (p as { toolCallId: string }).toolCallId),
        ),
      )

      // Check if any tool calls are still pending
      const allToolCalls = messages.flatMap((msg) =>
        msg.parts.filter((p) => p.type === 'tool-call'),
      )
      const pendingCalls = allToolCalls.filter(
        (tc) =>
          tc.state !== 'approval-responded' &&
          tc.output === undefined &&
          !resultIds.has(tc.id),
      )
      if (pendingCalls.length === 0 && allToolCalls.length > 0) {
        setTestComplete(true)
      }
    }
  }, [isLoading, messages, testStartTime])

  const handleSendMessage = useCallback(() => {
    // Reset test state
    setToolEvents([])
    setTestComplete(false)
    setTestStartTime(Date.now())
    respondedApprovals.current.clear()
    sendMessage(`[${scenario}] run test`)
  }, [sendMessage])

  // Extract tool call parts from messages for display. This harness inspects
  // `approval` across a mixed tool set, so it uses the generic (untyped)
  // `ToolCallPart` view — the typed per-tool parts gate `approval` behind
  // `needsApproval`, which is exactly what we don't want to narrow on here.
  const toolCalls: Array<ToolCallPart & { messageId: string }> =
    messages.flatMap((msg) =>
      msg.parts
        .filter(
          (p): p is Extract<typeof p, { type: 'tool-call' }> =>
            p.type === 'tool-call',
        )
        .map((p) => ({
          messageId: msg.id,
          ...p,
        })),
    )

  // Extract tool result parts (for server tools)
  const toolResultIds = new Set(
    messages.flatMap((msg) =>
      msg.parts
        .filter((p) => p.type === 'tool-result')
        .map((p) => (p as { toolCallId: string }).toolCallId),
    ),
  )

  // Extract approval requests
  const pendingApprovals = toolCalls.filter(
    (tc) => tc.approval?.needsApproval && tc.state === 'approval-requested',
  )

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        padding: '20px',
        fontFamily: 'system-ui, sans-serif',
        color: '#e2e8f0',
      }}
    >
      <h1 style={{ marginTop: 0 }}>Tool Testing Page</h1>

      {/* Scenario Selector */}
      <div style={{ marginBottom: '20px' }}>
        <label htmlFor="scenario-select" style={{ fontWeight: 'bold' }}>
          Test Scenario:{' '}
        </label>
        <select
          id="scenario-select"
          value={scenario}
          onChange={(e) => setScenario(e.target.value)}
          style={{
            padding: '8px',
            fontSize: '14px',
            backgroundColor: '#1e293b',
            color: '#e2e8f0',
            border: '1px solid #475569',
            borderRadius: '4px',
          }}
        >
          <optgroup label="Basic Scenarios">
            {SCENARIO_LIST.filter((s) => s.category === 'basic').map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </optgroup>
          <optgroup label="Race Condition / Event Flow">
            {SCENARIO_LIST.filter((s) => s.category === 'race').map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </optgroup>
        </select>
        {testComplete && (
          <span
            id="test-complete-indicator"
            style={{
              marginLeft: '10px',
              color: '#28a745',
              fontWeight: 'bold',
            }}
          >
            ✓ Test Complete
          </span>
        )}
      </div>

      {/* Error Display */}
      {error && (
        <div
          id="error-display"
          style={{
            padding: '10px',
            background: 'rgba(220, 53, 69, 0.15)',
            border: '1px solid rgba(220, 53, 69, 0.4)',
            borderRadius: '4px',
            marginBottom: '10px',
            color: '#f8a4a4',
          }}
        >
          Error: {error.message}
        </div>
      )}

      {/* Controls */}
      <div style={{ display: 'flex', gap: '10px', marginBottom: '20px' }}>
        <button
          id="run-test-button"
          onClick={handleSendMessage}
          disabled={isLoading}
          style={{
            padding: '10px 20px',
            fontSize: '14px',
            backgroundColor: '#007bff',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: isLoading ? 'not-allowed' : 'pointer',
            opacity: isLoading ? 0.7 : 1,
          }}
        >
          Run Test
        </button>
        <button onClick={clear}>Clear chat</button>
        {isLoading && (
          <button
            id="stop-button"
            onClick={stop}
            style={{
              padding: '10px 20px',
              fontSize: '14px',
              backgroundColor: '#dc3545',
              color: 'white',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer',
            }}
          >
            Stop
          </button>
        )}
      </div>

      {/* Pending Approvals */}
      {pendingApprovals.length > 0 && (
        <div
          id="approval-section"
          style={{
            marginBottom: '20px',
            padding: '15px',
            backgroundColor: 'rgba(255, 193, 7, 0.15)',
            borderRadius: '4px',
            border: '1px solid rgba(255, 193, 7, 0.4)',
          }}
        >
          <h3 style={{ margin: '0 0 10px 0' }}>
            Pending Approvals (
            <span id="pending-approval-count">{pendingApprovals.length}</span>)
          </h3>
          {pendingApprovals.map((tc) => (
            <div
              key={tc.id}
              data-approval-id={tc.approval?.id}
              data-tool-name={tc.name}
              className="approval-request"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                marginBottom: '10px',
              }}
            >
              <span>
                <strong>{tc.name}</strong>: {JSON.stringify(tc.arguments)}
              </span>
              <button
                id={`approve-${tc.id}`}
                className="approve-button"
                onClick={() => {
                  const approvalId = tc.approval?.id
                  if (
                    !approvalId ||
                    respondedApprovals.current.has(approvalId)
                  ) {
                    return
                  }
                  const interrupt = (
                    interrupts as ReadonlyArray<{
                      kind: string
                      id?: string
                      interruptId?: string
                      toolCallId?: string
                      status?: string
                      resolveInterrupt: (approved: boolean) => void
                    }>
                  ).find(
                    (item) =>
                      item.status === 'pending' &&
                      (item.toolCallId === tc.id ||
                        item.id === approvalId ||
                        item.interruptId === approvalId),
                  )
                  if (!interrupt) return
                  respondedApprovals.current.add(approvalId)
                  addEvent({
                    type: 'approval-granted',
                    toolName: tc.name,
                    toolCallId: tc.id,
                  })
                  interrupt.resolveInterrupt(true)
                }}
                style={{
                  padding: '5px 15px',
                  backgroundColor: '#28a745',
                  color: 'white',
                  border: 'none',
                  borderRadius: '4px',
                  cursor: 'pointer',
                }}
              >
                Approve
              </button>
              <button
                id={`deny-${tc.id}`}
                className="deny-button"
                onClick={() => {
                  const approvalId = tc.approval?.id
                  if (
                    !approvalId ||
                    respondedApprovals.current.has(approvalId)
                  ) {
                    return
                  }
                  const interrupt = (
                    interrupts as ReadonlyArray<{
                      kind: string
                      id?: string
                      interruptId?: string
                      toolCallId?: string
                      status?: string
                      resolveInterrupt: (approved: boolean) => void
                    }>
                  ).find(
                    (item) =>
                      item.status === 'pending' &&
                      (item.toolCallId === tc.id ||
                        item.id === approvalId ||
                        item.interruptId === approvalId),
                  )
                  if (!interrupt) return
                  respondedApprovals.current.add(approvalId)
                  addEvent({
                    type: 'approval-denied',
                    toolName: tc.name,
                    toolCallId: tc.id,
                  })
                  interrupt.resolveInterrupt(false)
                }}
                style={{
                  padding: '5px 15px',
                  backgroundColor: '#dc3545',
                  color: 'white',
                  border: 'none',
                  borderRadius: '4px',
                  cursor: 'pointer',
                }}
              >
                Deny
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Event Log - tracks execution flow for testing */}
      <div
        id="event-log-section"
        style={{
          marginBottom: '20px',
          padding: '15px',
          backgroundColor: 'rgba(23, 162, 184, 0.1)',
          borderRadius: '4px',
          border: '1px solid rgba(23, 162, 184, 0.3)',
          maxHeight: '150px',
          overflow: 'auto',
        }}
      >
        <h3 style={{ margin: '0 0 10px 0' }}>
          Event Log (<span id="event-count">{toolEvents.length}</span>)
        </h3>
        {toolEvents.length === 0 ? (
          <p style={{ color: '#8899aa', margin: 0 }}>No events yet</p>
        ) : (
          <div id="event-log">
            {toolEvents.map((event, i) => (
              <div
                key={i}
                className={`event-entry event-${event.type}`}
                data-event-type={event.type}
                data-tool-name={event.toolName}
                style={{
                  fontFamily: 'monospace',
                  fontSize: '11px',
                  marginBottom: '2px',
                  color:
                    event.type === 'execution-complete' ||
                    event.type === 'approval-granted'
                      ? '#6ee7b7'
                      : event.type === 'error' ||
                          event.type === 'approval-denied'
                        ? '#fca5a5'
                        : '#67e8f9',
                }}
              >
                [
                {new Date(event.timestamp)
                  .toISOString()
                  .split('T')[1]
                  ?.slice(0, 12)}
                ] <strong>{event.type}</strong>: {event.toolName}
                {event.details ? ` - ${event.details}` : ''}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Tool Calls Display */}
      <div
        id="tool-calls-section"
        style={{
          marginBottom: '20px',
          padding: '15px',
          backgroundColor: 'rgba(100, 116, 139, 0.1)',
          borderRadius: '4px',
          border: '1px solid rgba(100, 116, 139, 0.3)',
          maxHeight: '200px',
          overflow: 'auto',
        }}
      >
        <h3 style={{ margin: '0 0 10px 0' }}>Tool Calls</h3>
        {toolCalls.length === 0 ? (
          <p style={{ color: '#8899aa' }}>No tool calls yet</p>
        ) : (
          <table style={{ width: '100%', fontSize: '12px' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Tool</th>
                <th style={{ textAlign: 'left' }}>State</th>
                <th style={{ textAlign: 'left' }}>Arguments</th>
                <th style={{ textAlign: 'left' }}>Output</th>
              </tr>
            </thead>
            <tbody id="tool-calls-table">
              {toolCalls.map((tc) => (
                <tr key={tc.id} data-tool-id={tc.id} data-tool-state={tc.state}>
                  <td>{tc.name}</td>
                  <td>
                    <span
                      style={{
                        padding: '2px 6px',
                        borderRadius: '3px',
                        backgroundColor:
                          tc.output !== undefined ||
                          tc.state === 'approval-responded'
                            ? '#28a745'
                            : tc.state === 'input-streaming'
                              ? '#ffc107'
                              : tc.state === 'approval-requested'
                                ? '#17a2b8'
                                : '#6c757d',
                        color: 'white',
                        fontSize: '11px',
                      }}
                    >
                      {tc.state}
                    </span>
                  </td>
                  <td style={{ fontFamily: 'monospace' }}>
                    {typeof tc.arguments === 'string'
                      ? tc.arguments
                      : JSON.stringify(tc.arguments)}
                  </td>
                  <td style={{ fontFamily: 'monospace' }}>
                    {tc.output ? JSON.stringify(tc.output) : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Messages JSON Display */}
      <div
        id="messages-json"
        style={{
          flex: 1,
          overflow: 'auto',
          padding: '10px',
          backgroundColor: 'rgba(15, 23, 42, 0.6)',
          border: '1px solid rgba(100, 116, 139, 0.3)',
          borderRadius: '4px',
          fontFamily: 'monospace',
          fontSize: '12px',
          color: '#94a3b8',
        }}
      >
        <pre
          id="messages-json-content"
          style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
        >
          {JSON.stringify(messages, null, 2)}
        </pre>
      </div>

      {/* Test metadata for assertions */}
      <div
        id="test-metadata"
        style={{ display: 'none' }}
        data-scenario={scenario}
        data-history-fixture={historyFixture || ''}
        data-is-loading={isLoading.toString()}
        data-test-complete={testComplete.toString()}
        data-tool-call-count={toolCalls.length}
        data-pending-approval-count={pendingApprovals.length}
        data-complete-tool-count={
          toolCalls.filter(
            (tc) =>
              tc.state === 'approval-responded' ||
              tc.output !== undefined ||
              toolResultIds.has(tc.id),
          ).length
        }
        data-event-count={toolEvents.length}
        data-execution-start-count={
          toolEvents.filter((e) => e.type === 'execution-start').length
        }
        data-execution-complete-count={
          toolEvents.filter((e) => e.type === 'execution-complete').length
        }
        data-approval-granted-count={
          toolEvents.filter((e) => e.type === 'approval-granted').length
        }
        data-approval-denied-count={
          toolEvents.filter((e) => e.type === 'approval-denied').length
        }
        data-custom-event-count={
          toolEvents.filter((e) => e.type === 'custom-event').length
        }
        data-has-error={(!!error).toString()}
        data-error-message={error?.message || ''}
        data-error-raw-event={
          error && 'rawEvent' in error
            ? JSON.stringify((error as { rawEvent?: unknown }).rawEvent)
            : ''
        }
      />

      {/* Event log as JSON for easy parsing in tests */}
      <script
        id="event-log-json"
        type="application/json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(toolEvents) }}
      />

      {/* Tool calls as JSON for easy parsing in tests */}
      <script
        id="tool-calls-json"
        type="application/json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(
            toolCalls.map((tc) => ({
              id: tc.id,
              name: tc.name,
              state: tc.state,
              hasOutput: !!tc.output,
            })),
          ),
        }}
      />
    </div>
  )
}

export const Route = createFileRoute('/tools-test')({
  component: ToolsTestPage,
  validateSearch: (search: Record<string, unknown>) => {
    return {
      testId: typeof search.testId === 'string' ? search.testId : undefined,
      aimockPort: parseAimockPort(search.aimockPort),
      historyFixture:
        typeof search.historyFixture === 'string'
          ? search.historyFixture
          : undefined,
      scenario:
        typeof search.scenario === 'string' ? search.scenario : undefined,
    }
  },
})
