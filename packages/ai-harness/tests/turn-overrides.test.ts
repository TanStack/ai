import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EventType, toolDefinition } from '@tanstack/ai'
import { defineByokProvider, keyedAdapter } from '@tanstack/ai/byok'
import {
  NO_OWNER_EPOCH,
  memoryLogStore,
  memoryPersistence,
} from '@tanstack/ai-persistence'
import {
  createHarnessHost,
  defineHarness,
  definePlugin,
  durableTool,
  logIdOf,
} from '../src'
import {
  CRASHING_OWNERSHIP,
  after,
  gate,
  messageTexts,
  mockAdapter,
  ownershipExpired,
  text,
  toolCall,
  untilAborted,
} from './helpers'
import { isRecord } from '../src/utils'
import type {
  AnyChatMiddleware,
  AnyTool,
  ModelMessage,
  PromptCacheOptions,
  ReasoningRequest,
} from '@tanstack/ai'
import type {
  HarnessConfig,
  OwnershipOptions,
  PluginContributions,
} from '../src'
import type { Reply } from './helpers'

// Coverage runs in CI are slow, so polled checks wait up to 5 s.
const waitFor = <T>(
  check: () => T | Promise<T>,
  options?: { timeout?: number; interval?: number },
) => vi.waitFor(check, { timeout: 5_000, ...options })

const THREAD = 't1'
/** The id of the log of `THREAD` in the store. */
const LOG = logIdOf({ logId: THREAD })
const HIGH: ReasoningRequest = { level: 'high', summary: true }
const LOW: ReasoningRequest = { level: 'low', summary: false }

afterEach(() => {
  vi.unstubAllEnvs()
})

function durablePersistence() {
  const { metadata } = memoryPersistence().stores
  return { stores: { log: memoryLogStore(), metadata } }
}

type Durable = ReturnType<typeof durablePersistence>

/** The ephemeral messages that the overrides record of the log keeps. */
async function loggedEphemeral(persistence: Durable) {
  // The fold drops the overrides of a settled turn, so read the records.
  const entries = await persistence.stores.log.read({ logId: LOG })
  return entries.flatMap(({ record }) =>
    record.type === 'harness.input.turn' && isRecord(record.overrides)
      ? ((record.overrides.ephemeral as Array<ModelMessage> | undefined) ?? [])
      : [],
  )
}

/** Open a session whose default adapter answers with `replies`. */
async function open(
  replies: Array<Reply>,
  extras: Omit<HarnessConfig, 'name' | 'adapter'> = {},
  options: {
    persistence?: Durable
    promptCache?: PromptCacheOptions
    ownership?: OwnershipOptions
  } = {},
) {
  const { adapter, calls } = mockAdapter(replies)
  const host = createHarnessHost({
    persistence: options.persistence ?? memoryPersistence(),
    ...(options.ownership ? { ownership: options.ownership } : {}),
  })
  const session = await host.open(
    defineHarness({ name: 'test/turn-overrides', adapter, ...extras }),
    {
      threadId: THREAD,
      ...(options.promptCache ? { promptCache: options.promptCache } : {}),
    },
  )
  return { host, session, calls }
}

/** A tool that answers `found`, after `during` when it is set. */
const lookupTool = (during?: () => Promise<void>) =>
  toolDefinition({
    name: 'lookup',
    description: 'Look something up',
    inputSchema: z.object({ q: z.string() }),
  }).server(async () => {
    await during?.()
    return 'found'
  })

const lookup = lookupTool()

/** A model call that ends with a RUN_ERROR. */
const failsWith =
  (message: string): Reply =>
  () => [
    {
      type: EventType.RUN_STARTED,
      runId: 'r',
      threadId: 't',
      timestamp: Date.now(),
    },
    { type: EventType.RUN_ERROR, message, timestamp: Date.now() },
  ]

/** The names of the tools the adapter got on one call. */
const toolNames = (call: { tools?: ReadonlyArray<AnyTool> }) =>
  (call.tools ?? []).map((tool) => tool.name)

/** The content of the tool result for `toolCallId` in the transcript. */
const toolResult = (
  transcript: ReadonlyArray<ModelMessage>,
  toolCallId: string,
) =>
  transcript.find(
    (message) => message.role === 'tool' && message.toolCallId === toolCallId,
  )?.content

/** The records of the log, of one type. */
async function recordsOf(persistence: Durable, type: string) {
  return (await persistence.stores.log.read({ logId: LOG }))
    .map((entry) => entry.record)
    .filter((record) => record.type === type)
}

describe('turn overrides: adapter', () => {
  it('uses the turn adapter in the tool loop and in a retry, then the default again', async () => {
    const turnModel = mockAdapter([
      () => toolCall('lookup', { q: 'x' }),
      failsWith('overloaded'),
      () => text('done'),
    ])
    const { host, session, calls } = await open([() => text('default')], {
      tools: [lookup],
      turn: {
        onModelError: ({ retries }) => (retries === 0 ? 'retry' : undefined),
      },
    })

    expect(
      await session.send('go', { overrides: { adapter: turnModel.adapter } }),
    ).toEqual({ text: 'done', media: [] })
    expect(await session.send('again')).toEqual({
      text: 'default',
      media: [],
    })

    expect(turnModel.calls).toHaveLength(3)
    expect(calls).toHaveLength(1)
    await host.close()
  })

  it('builds a keyed turn adapter with the key of the user', async () => {
    vi.stubEnv('TURN_OVERRIDES_TEST_KEY', 'sk-env-1234')
    const provider = defineByokProvider({
      id: 'turn-test',
      label: 'Turn test',
      env: 'TURN_OVERRIDES_TEST_KEY',
    })
    const turnModel = mockAdapter([() => text('keyed')])
    const keys: Array<string> = []
    const keyed = keyedAdapter(provider, (key) => {
      keys.push(key)
      return turnModel.adapter
    })
    const { host, session } = await open([])

    expect(await session.send('go', { overrides: { adapter: keyed } })).toEqual(
      { text: 'keyed', media: [] },
    )
    expect(keys).toEqual(['sk-env-1234'])
    await host.close()
  })

  it('runs a followUp with its overrides', async () => {
    const turnModel = mockAdapter([() => text('followed')])
    const { host, session, calls } = await open([])

    await session.send('go', {
      mode: 'followUp',
      inputId: 'follow-1',
      overrides: { adapter: turnModel.adapter },
    }).receipt

    expect(await session.settled({ inputId: 'follow-1' })).toMatchObject({
      outcome: 'completed',
    })
    expect(turnModel.calls).toHaveLength(1)
    expect(calls).toHaveLength(0)
    await host.close()
  })
})

describe('turn overrides: reasoning and prompt cache', () => {
  it('sends the turn reasoning and prompt cache for that turn only', async () => {
    const { host, session, calls } = await open(
      [() => text('a'), () => text('b')],
      {},
      { promptCache: 'long' },
    )

    await session.send('go', {
      overrides: { reasoning: HIGH, promptCache: { key: 'turn-key' } },
    })
    await session.send('again')

    expect(calls[0].reasoning).toEqual({ level: 'high', summary: true })
    // The session retention stays. Only the key changes.
    expect(calls[0].promptCache).toEqual({
      retention: 'long',
      key: 'turn-key',
    })
    expect(calls[1].reasoning).toBeUndefined()
    expect(calls[1].promptCache).toEqual({ retention: 'long', key: THREAD })
    await host.close()
  })

  it('takes a reasoning level alone, the same as chat()', async () => {
    const { host, session, calls } = await open(
      [() => text('a'), () => text('b')],
      { reasoning: 'low' },
    )

    await session.send('one')
    await session.send('two', { overrides: { reasoning: 'high' } })

    expect(calls.map((call) => call.reasoning)).toEqual([
      { level: 'low', summary: true },
      { level: 'high', summary: true },
    ])
    await host.close()
  })

  it('sends HarnessConfig.reasoning on every turn, and a turn value replaces it', async () => {
    const { host, session, calls } = await open(
      [() => text('a'), () => text('b'), () => text('c')],
      { reasoning: LOW },
    )

    await session.send('one')
    await session.send('two')
    await session.send('three', { overrides: { reasoning: HIGH } })

    expect(calls.map((call) => call.reasoning)).toEqual([
      { level: 'low', summary: false },
      { level: 'low', summary: false },
      { level: 'high', summary: true },
    ])
    await host.close()
  })
})

describe('turn overrides: tools', () => {
  it('lets the model call a turn tool in that turn only', async () => {
    const { host, session, calls } = await open([
      () => toolCall('lookup', { q: 'x' }, 'call-lookup'),
      () => text('done'),
      () => text('again'),
    ])

    await session.send('go', { overrides: { tools: [lookup] } })
    await session.send('again')

    expect(toolResult(await session.transcript(), 'call-lookup')).toBe('found')
    expect(toolNames(calls[0])).toEqual(['lookup'])
    expect(toolNames(calls[2])).toEqual([])
    await host.close()
  })

  it('keeps a turn tool when a middleware returns only the static tools', async () => {
    const look = toolDefinition({ name: 'look', description: 'Look' }).server(
      async () => 'seen',
    )
    const onlyStatic: AnyChatMiddleware = {
      name: 'only-static',
      onConfig: () => ({ tools: [look] }),
    }
    const { host, session, calls } = await open(
      [() => toolCall('lookup', { q: 'x' }, 'call-lookup'), () => text('done')],
      { tools: [look], middleware: [onlyStatic] },
    )

    await session.send('go', { overrides: { tools: [lookup] } })

    expect(toolNames(calls[0])).toEqual(['look', 'lookup'])
    expect(toolResult(await session.transcript(), 'call-lookup')).toBe('found')
    await host.close()
  })

  it('gives a durable turn tool step and append on a durable host', async () => {
    const persistence = durablePersistence()
    const note = durableTool(
      toolDefinition({ name: 'note', description: 'Write a note' }),
      async (_args, { step, append }) => {
        append([{ type: 'app.note', value: 1 }])
        return step.do('write', async () => 'noted')
      },
    )
    const { host, session } = await open(
      [() => toolCall('note', {}, 'call-note'), () => text('done')],
      {},
      { persistence },
    )

    await session.send('note it', { overrides: { tools: [note] } })

    expect(toolResult(await session.transcript(), 'call-note')).toBe('noted')
    expect(await recordsOf(persistence, 'app.note')).toEqual([
      { type: 'app.note', value: 1 },
    ])
    expect(
      (await recordsOf(persistence, 'harness.tool.step')).map(
        (record) => record.name,
      ),
    ).toEqual(['write'])
    await host.close()
  })

  it('fails a turn tool with the name of a static tool, like two static tools', async () => {
    const other = toolDefinition({
      name: 'lookup',
      description: 'Look something up somewhere else',
      inputSchema: z.object({ q: z.string() }),
    }).server(async () => 'other')
    const duplicate =
      'Cannot pass two tools named "lookup" in the same chat() call.'
    const twoStatic = await open([() => text('never')], {
      tools: [lookup, other],
    })
    const clash = await open([() => text('never')], { tools: [lookup] })

    await expect(twoStatic.session.send('go')).rejects.toThrow(duplicate)
    await expect(
      clash.session.send('go', { overrides: { tools: [other] } }),
    ).rejects.toThrow(duplicate)

    expect(clash.calls).toHaveLength(0)
    await twoStatic.host.close()
    await clash.host.close()
  })
})

describe('turn overrides: queue, steer, and recovery', () => {
  it('runs a queued turn with its overrides after the running turn ends', async () => {
    const release = gate()
    const turnModel = mockAdapter([() => text('second')])
    const { host, session, calls } = await open([
      after(release.opened, 'first'),
    ])

    const first = session.send('one')
    const second = session.send('two', {
      overrides: { adapter: turnModel.adapter },
    })
    expect((await second.receipt).status).toBe('queued')
    release.open()

    expect(await first).toEqual({ text: 'first', media: [] })
    expect(await second).toEqual({ text: 'second', media: [] })
    expect(calls).toHaveLength(1)
    expect(turnModel.calls).toHaveLength(1)
    await host.close()
  })

  it('gives a steer that joins a turn the overrides of that turn', async () => {
    const toolRuns = gate()
    const release = gate()
    const slowLookup = lookupTool(async () => {
      toolRuns.open()
      await release.opened
    })
    const hostModel = mockAdapter([
      () => toolCall('lookup', { q: 'x' }),
      () => text('done'),
    ])
    const steerModel = mockAdapter([() => text('never')])
    const { host, session, calls } = await open([], { tools: [slowLookup] })

    const turn = session.send('one', {
      overrides: { adapter: hostModel.adapter },
    })
    await toolRuns.opened
    const steer = session.send('two', {
      busy: 'steer',
      overrides: { adapter: steerModel.adapter },
    })
    await steer.receipt
    release.open()

    expect(await turn).toEqual({ text: 'done', media: [] })
    expect(await steer).toEqual({ text: 'done', media: [] })
    expect(messageTexts(hostModel.calls[1])).toContain('two')
    expect(steerModel.calls).toHaveLength(0)
    expect(calls).toHaveLength(0)
    await host.close()
  })

  it('runs a steer that does not join as its own turn, with its own overrides', async () => {
    const release = gate()
    const hostModel = mockAdapter([after(release.opened, 'first')])
    const steerModel = mockAdapter([() => text('second')])
    const { host, session, calls } = await open([], {
      turn: { canJoin: () => false },
    })

    const turn = session.send('one', {
      overrides: { adapter: hostModel.adapter },
    })
    await waitFor(() => expect(hostModel.calls).toHaveLength(1))
    const steer = session.send('two', {
      busy: 'steer',
      overrides: { adapter: steerModel.adapter },
    })
    await steer.receipt
    release.open()

    expect(await turn).toEqual({ text: 'first', media: [] })
    expect(await steer).toEqual({ text: 'second', media: [] })
    expect(hostModel.calls).toHaveLength(1)
    expect(steerModel.calls).toHaveLength(1)
    expect(calls).toHaveLength(0)
    await host.close()
  })

  it('runs a recovered turn after a restart with its JSON overrides, without its adapter', async () => {
    const persistence = durablePersistence()
    const stopped = mockAdapter([untilAborted()])
    const first = await open(
      [],
      {},
      { persistence, ownership: CRASHING_OWNERSHIP },
    )
    void first.session
      .send('go', {
        inputId: 'in-1',
        overrides: {
          adapter: stopped.adapter,
          reasoning: HIGH,
          promptCache: { key: 'turn-key' },
        },
      })
      .then(
        () => {},
        () => {},
      )
    await waitFor(() => expect(stopped.calls).toHaveLength(1))
    // The first host stops: its ownership of the log expires.
    await ownershipExpired()

    const next = await open([() => text('recovered')], {}, { persistence })

    expect(await next.session.settled({ inputId: 'in-1' })).toMatchObject({
      outcome: 'completed',
    })
    // The adapter object is not in the log: the harness adapter runs it.
    expect(stopped.calls).toHaveLength(1)
    expect(next.calls).toHaveLength(1)
    expect(next.calls[0].reasoning).toEqual(HIGH)
    expect(next.calls[0].promptCache).toEqual({
      retention: 'short',
      key: 'turn-key',
    })
    const warnings = (await persistence.stores.log.read({ logId: LOG }))
      .map(({ record }) => record.event)
      .filter(
        (event) =>
          isRecord(event) &&
          event.name === 'harness.plugin.warning' &&
          isRecord(event.value) &&
          event.value.plugin === 'harness:overrides',
      )
    expect(warnings).toHaveLength(1)
    await first.host.close().catch(() => {})
    await next.host.close()
  })

  it('runs a recovered turn with the overrides that the recover hook returns', async () => {
    const persistence = durablePersistence()
    const stopped = mockAdapter([untilAborted()])
    const first = await open(
      [],
      {},
      { persistence, ownership: CRASHING_OWNERSHIP },
    )
    void first.session
      .send('go', {
        inputId: 'in-1',
        overrides: { adapter: stopped.adapter },
      })
      .then(
        () => {},
        () => {},
      )
    await waitFor(() => expect(stopped.calls).toHaveLength(1))
    // The first host stops: its ownership of the log expires.
    await ownershipExpired()
    const recovered = mockAdapter([() => text('recovered')])

    const next = await open(
      [],
      {
        durability: {
          recover: () => ({
            action: 'run',
            overrides: { adapter: recovered.adapter, reasoning: HIGH },
          }),
        },
      },
      { persistence },
    )

    expect(await next.session.settled({ inputId: 'in-1' })).toMatchObject({
      outcome: 'completed',
    })
    expect(next.calls).toHaveLength(0)
    expect(recovered.calls).toHaveLength(1)
    expect(recovered.calls[0].reasoning).toEqual(HIGH)
    await first.host.close().catch(() => {})
    await next.host.close()
  })
})

describe('turn overrides: plugin adapter picker', () => {
  it('gives the picker the turn, and the turn adapter wins over its pick', async () => {
    type PickerTurn = Parameters<NonNullable<PluginContributions['adapter']>>[0]
    const seen: Array<PickerTurn> = []
    const picked = mockAdapter([() => text('picked')])
    const turnModel = mockAdapter([() => text('turn')])
    const picker = definePlugin({
      name: 'test/picker',
      setup: () => ({
        adapter: (turn) => {
          seen.push(turn)
          return picked.adapter
        },
      }),
    })
    const { host, session, calls } = await open([], {
      plugins: () => [picker],
    })
    const overrides = { adapter: turnModel.adapter }

    const turn = session.send('go', { inputId: 'in-7', overrides })

    expect(await turn).toEqual({ text: 'turn', media: [] })
    expect(seen).toEqual([
      {
        operationId: turn.id,
        inputId: 'in-7',
        message: 'go',
        overrides,
        run: expect.objectContaining({ runId: turn.id }),
        attempt: 1,
        // Set after the pick, from the adapter the turn runs on.
        model: 'mock/test-model',
      },
    ])
    expect(picked.calls).toHaveLength(0)
    expect(calls).toHaveLength(0)
    await host.close()
  })
})

describe('ephemeral input', () => {
  const NOTE = 'Answer in one word.'
  const note: Array<ModelMessage> = [{ role: 'user', content: NOTE }]

  it('gives the ephemeral messages of a prompt to the model, and only the log keeps them', async () => {
    const persistence = durablePersistence()
    const { host, session, calls } = await open(
      [() => text('done')],
      {},
      { persistence },
    )

    expect(await session.send('go', { ephemeral: note })).toEqual({
      text: 'done',
      media: [],
    })

    expect(messageTexts(calls[0])).toEqual(['go', NOTE])
    expect(JSON.stringify(await session.transcript())).not.toContain(NOTE)
    expect(await loggedEphemeral(persistence)).toEqual(note)
    await host.close()
  })

  it('gives the ephemeral messages of continue to the model, and only the log keeps them', async () => {
    const persistence = durablePersistence()
    await persistence.stores.log.append({
      logId: LOG,
      seq: 1,
      epoch: NO_OWNER_EPOCH,
      records: [
        {
          type: 'harness.transcript',
          keep: 0,
          add: [{ id: 'u1', role: 'user', content: 'go' }],
        },
      ],
    })
    const { host, session, calls } = await open(
      [() => text('done')],
      {},
      { persistence },
    )

    expect(await session.continueWithoutMessage({ ephemeral: note })).toEqual({
      text: 'done',
      media: [],
    })

    expect(messageTexts(calls[0])).toEqual(['go', NOTE])
    expect(JSON.stringify(await session.transcript())).not.toContain(NOTE)
    expect(await loggedEphemeral(persistence)).toEqual(note)
    await host.close()
  })

  it('keeps the ephemeral messages at the start of the turn at each model call', async () => {
    const { host, session, calls } = await open(
      [
        () => text('one'),
        () => toolCall('lookup', { q: 'x' }),
        () => text('done'),
      ],
      { tools: [lookup] },
    )

    await session.send('first')
    await session.send('look', { ephemeral: note })

    // The tool-call message has no text: its content is null.
    expect(messageTexts(calls[1])).toEqual(['first', 'one', 'look', NOTE])
    expect(messageTexts(calls[2])).toEqual([
      'first',
      'one',
      'look',
      NOTE,
      'null',
      'found',
    ])
    expect(JSON.stringify(await session.transcript())).not.toContain(NOTE)
    await host.close()
  })
})

describe('turn overrides: resolve', () => {
  it('continues a stopped turn on its overrides.model and gives them to plugin adapter()', async () => {
    const small = mockAdapter([() => text('small')])
    const large = mockAdapter([
      () => toolCall('approve_action', {}),
      () => text('large'),
    ])
    const approveAction = toolDefinition({
      name: 'approve_action',
      description: 'Needs approval.',
      needsApproval: true,
      inputSchema: z.object({}),
    }).server(() => ({ ok: true }))

    type PickerTurn = Parameters<NonNullable<PluginContributions['adapter']>>[0]
    const seen: Array<PickerTurn> = []
    const watcher = definePlugin({
      name: 'test/resolve-overrides-watcher',
      setup: () => ({
        adapter: (turn) => {
          seen.push(turn)
          return undefined
        },
      }),
    })

    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(
      defineHarness({
        name: 'resolve-overrides',
        adapter: small.adapter,
        models: { small: small.adapter, large: large.adapter },
        tools: [approveAction],
        plugins: () => [watcher],
      }),
      { threadId: 'resolve-overrides-t1' },
    )

    const turn = await session.send('Deploy.', {
      inputId: 'deploy',
      overrides: {
        model: 'large',
        modelOptions: { temperature: 0.2 },
      },
    })
    const interruptId = turn.interrupts?.[0]?.id
    expect(interruptId).toBeDefined()
    expect(large.calls).toHaveLength(1)
    expect(small.calls).toHaveLength(0)

    await session.resolve({
      resume: [
        {
          interruptId: interruptId!,
          status: 'resolved',
          payload: { approved: true },
        },
      ],
      inputId: 'approve',
    })
    expect(await session.settled({ inputId: 'approve' })).toMatchObject({
      outcome: 'completed',
    })

    expect(
      seen.map(({ inputId, overrides }) => ({ inputId, overrides })),
    ).toEqual([
      {
        inputId: 'deploy',
        overrides: { model: 'large', modelOptions: { temperature: 0.2 } },
      },
      {
        inputId: 'approve',
        overrides: { model: 'large', modelOptions: { temperature: 0.2 } },
      },
    ])
    expect(large.calls).toHaveLength(2)
    expect(small.calls).toHaveLength(0)
    await host.close()
  })

  it('keeps the model when a new host resolves, and warns that the adapter is gone', async () => {
    const persistence = memoryPersistence()
    const threadId = 'resolve-overrides-restart'
    const small = mockAdapter([() => text('small')])
    const custom = mockAdapter([() => toolCall('approve_action', {})])
    const large = mockAdapter([() => text('large')])
    const approveAction = toolDefinition({
      name: 'approve_action',
      description: 'Needs approval.',
      needsApproval: true,
      inputSchema: z.object({}),
    }).server(() => ({ ok: true }))
    const harness = {
      name: 'resolve-overrides-restart',
      tools: [approveAction],
    }
    const host = createHarnessHost({ persistence })
    const session = await host.open(
      defineHarness({
        ...harness,
        adapter: small.adapter,
        models: { small: small.adapter, large: large.adapter },
      }),
      { threadId },
    )
    const turn = await session.send('Deploy.', {
      inputId: 'deploy',
      overrides: {
        model: 'large',
        modelOptions: { temperature: 0.2 },
        adapter: custom.adapter,
      },
    })
    const interruptId = turn.interrupts?.[0]?.id
    expect(interruptId).toBeDefined()
    expect(custom.calls).toHaveLength(1)
    await host.close()

    const nextSmall = mockAdapter([() => text('small')])
    const nextLarge = mockAdapter([() => text('large')])
    const next = createHarnessHost({ persistence })
    const resumed = await next.open(
      defineHarness({
        ...harness,
        adapter: nextSmall.adapter,
        models: { small: nextSmall.adapter, large: nextLarge.adapter },
      }),
      { threadId },
    )
    await resumed.resolve({
      resume: [
        {
          interruptId: interruptId!,
          status: 'resolved',
          payload: { approved: true },
        },
      ],
      inputId: 'approve',
    })
    expect(await resumed.settled({ inputId: 'approve' })).toMatchObject({
      outcome: 'completed',
    })
    expect(nextLarge.calls).toHaveLength(1)
    expect(nextLarge.calls[0].modelOptions).toEqual({ temperature: 0.2 })
    expect(nextSmall.calls).toHaveLength(0)
    const warnings = (
      await persistence.stores.log.read({ logId: logIdOf({ logId: threadId }) })
    )
      .map(({ record }) => record.event)
      .filter(
        (event) =>
          isRecord(event) &&
          event.name === 'harness.plugin.warning' &&
          isRecord(event.value) &&
          event.value.plugin === 'harness:overrides',
      )
    expect(warnings).toHaveLength(1)
    await next.close()
  })
})
