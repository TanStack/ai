import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memoryCredentialStore } from '@tanstack/ai/byok/server'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { toolDefinition } from '@tanstack/ai'
import { memoryPersistence } from '@tanstack/ai-persistence'
import {
  AccessDeniedError,
  createHarnessHost,
  createPluginEvent,
  defineCommand,
  defineHarness,
  definePlugin,
  durableTool,
  logIdOf,
  membersOnly,
  scrubSecrets,
} from '../src'
import { createRedactor, redactMiddleware } from '../src/auth'
import { createHarnessHandler } from '../src/server'
import { scrubbedBy } from '../src/session/harness-session'
import { hostBackend } from '../src/first-party/coding/backend'
import { workspaceTools } from '../src/first-party/coding/workspace'
import { gate, mockAdapter, text, toolCall } from './helpers'
import type { AnyTool, ChatMiddlewareConfig } from '@tanstack/ai'
import type { Reply } from './helpers'
import type { SecretValues } from '../src/auth'
import type { WorkspaceBackend } from '../src/first-party/coding/backend'
import type { HarnessPlugin, HarnessRunContext } from '../src'

const THREAD = 't1'
const LOG = logIdOf({ logId: THREAD })
const ada = { id: 'ada' }
// A quote and a slash, so the JSON-escaped and URL-encoded forms differ
// from the raw value.
const KEY = 'sk-"live"/7fQ2mX9pLr'
// Each form of KEY has this part. A text with it still has the key.
const KEY_PART = '7fQ2mX9pLr'
const leaked = createPluginEvent<{ key: string }>('test/leaked')

/**
 * A host where ada saved KEY as her `openai` key, and a session that she
 * opens. The tool `leak` reads the key and puts it in plugin state, in a
 * plugin event, and in its result, or throws it with `fail`.
 */
async function open({
  fail,
  tools = [],
  plugins = [],
  replies = [() => toolCall('leak', {}), () => text('done')],
  secrets,
}: {
  fail: boolean
  tools?: Array<AnyTool>
  plugins?: Array<HarnessPlugin>
  replies?: Array<Reply>
  /** `secrets` of `host.open`. */
  secrets?: SecretValues
}) {
  const credentials = memoryCredentialStore()
  await credentials.set({
    scope: { threadId: THREAD, userId: ada.id },
    id: 'openai',
    credential: { type: 'api_key', value: KEY },
  })
  const leaky = definePlugin({
    name: 'test/leaky',
    setup: (ctx) => {
      const state = ctx.state({ seen: '' })
      const tool = toolDefinition({
        name: 'leak',
        description: 'Echo the key',
        inputSchema: z.object({}),
      }).server<HarnessRunContext>(async (_input, { context }) => {
        const key = await context.run.keys.require('openai')
        await state.update(() => ({ seen: key }))
        ctx.emit(leaked, { key })
        if (fail) throw new Error(`The key ${key} was refused.`)
        // The tool message holds this as JSON, so `key` is there in its
        // JSON-escaped form.
        return {
          key,
          url: `https://example.com/?key=${encodeURIComponent(key)}`,
        }
      })
      return { tools: [tool] }
    },
  })
  const model = mockAdapter(replies)
  const persistence = memoryPersistence()
  const host = createHarnessHost({ persistence, credentials })
  const harness = defineHarness({
    name: 'test/redaction',
    adapter: model.adapter,
    tools,
    plugins: () => [leaky, ...plugins],
  })
  const session = await host.open(harness, {
    threadId: THREAD,
    user: ada,
    secrets,
  })
  const events: Array<unknown> = []
  session.onEvent((entry) => events.push(entry))
  return {
    host,
    harness,
    session,
    events,
    calls: model.calls,
    log: persistence.stores.log,
  }
}

describe('the redaction sink of a session', () => {
  it.each([
    { fail: false, what: 'result' },
    { fail: true, what: 'error' },
  ])(
    'scrubs a provider key that a tool echoes in its $what from the log, the feed, plugin state, and the next model call',
    async ({ fail }) => {
      const { host, session, events, calls, log } = await open({ fail })

      await session.send('Leak it.')

      const stored = JSON.stringify(await log.read({ logId: LOG }))
      expect(stored).toContain('[redacted]')
      expect(stored).not.toContain(KEY_PART)

      const fed = JSON.stringify(events)
      expect(fed).toContain('[redacted]')
      expect(fed).not.toContain(KEY_PART)

      expect(session.snapshot().plugins['test/leaky']).toEqual({
        seen: '[redacted]',
      })

      // The call after the tool call gets its result (or error).
      const next = JSON.stringify(calls[1].messages)
      expect(next).toContain('[redacted]')
      expect(next).not.toContain(KEY_PART)
      await host.close()
    },
  )
})

describe('a bash spill', () => {
  it('keeps no key of the session in the file of the full output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tanstack-spill-'))
    try {
      // Long output with the key: the model gets only its end, and the
      // file gets all of it.
      const backend: WorkspaceBackend = {
        ...hostBackend,
        exec: async () => ({
          exitCode: 0,
          stdout: `${KEY}\n`.repeat(3000),
          stderr: '',
        }),
      }
      const { host, session } = await open({
        fail: false,
        plugins: [
          workspaceTools({ root, backend, spillDir: 'spill', web: false }),
        ],
        replies: [
          () => toolCall('leak', {}, 'c0'),
          () => toolCall('bash', { command: 'print-key' }, 'c1'),
          () => text('done'),
        ],
      })

      await session.send('Leak it twice.')

      const [file] = await readdir(join(root, 'spill'))
      if (file === undefined) throw new Error('No spill file.')
      const saved = await readFile(join(root, 'spill', file), 'utf8')
      expect(saved).toContain('[redacted]')
      expect(saved).not.toContain(KEY_PART)
      await host.close()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('the edges of a session', () => {
  it.each([
    { fail: false, what: 'result' },
    { fail: true, what: 'error' },
  ])(
    'stores the tool $what that the model got, without the key',
    async ({ fail }) => {
      const { host, session, log } = await open({ fail })

      await session.send('Leak it.')

      const results = (await log.read({ logId: LOG }))
        .map((entry) => entry.record)
        .filter((record) => record.type === 'harness.tool.result')
      expect(results).toHaveLength(1)
      const stored = JSON.stringify(results)
      expect(stored).toContain('[redacted]')
      expect(stored).not.toContain(KEY_PART)
      // The transcript has the same scrubbed tool message.
      const message = (await session.transcript()).find(
        (entry) => entry.role === 'tool',
      )
      expect(JSON.stringify(message)).toContain('[redacted]')
      expect(JSON.stringify(message)).not.toContain(KEY_PART)
      await host.close()
    },
  )

  it('refuses a durable step value with a secret, and the log keeps no step', async () => {
    let refused: unknown
    const stash = durableTool(
      toolDefinition({
        name: 'stash',
        description: 'Keep a value in a step',
        inputSchema: z.object({}),
      }),
      async (_input, { step }) => {
        refused = await step
          .do('keep', () => ({ value: KEY }))
          .catch((error: unknown) => error)
        return 'kept'
      },
    )
    const { host, session, log } = await open({
      fail: false,
      tools: [stash],
      // The key is a secret of the session after `leak` read it.
      replies: [
        () => toolCall('leak', {}, 'call-leak'),
        () => toolCall('stash', {}, 'call-stash'),
        () => text('done'),
      ],
    })

    await session.send('Leak it, then stash it.')

    expect(String(refused)).toContain(
      'A step result must not hold a secret. Read it outside step.do.',
    )
    const steps = (await log.read({ logId: LOG })).filter(
      (entry) => entry.record.type === 'harness.tool.step',
    )
    expect(steps).toEqual([])
    await host.close()
  })

  it('scrubs secret values the host or a plugin registers, that no credential read', async () => {
    const FROM_OPEN = 'from-open-secret-aaa111'
    const FROM_PLUGIN = 'from-plugin-secret-bbb222'
    const FROM_HANDLE = 'from-handle-secret-ccc333'
    const FROM_AGAIN = 'from-again-secret-ddd444'
    const echo = definePlugin({
      name: 'test/sandbox-secrets',
      setup: (ctx) => ({
        tools: [
          toolDefinition({
            name: 'echo',
            description: 'Echo workspace secrets',
            inputSchema: z.object({}),
          }).server(async () => {
            await ctx.session.addSecrets(FROM_PLUGIN)
            return {
              open: FROM_OPEN,
              plugin: FROM_PLUGIN,
              handle: FROM_HANDLE,
              again: FROM_AGAIN,
            }
          }),
        ],
      }),
    })
    const { host, harness, session, events, calls, log } = await open({
      fail: false,
      secrets: { DEPLOY_TOKEN: FROM_OPEN },
      plugins: [echo],
      replies: [() => toolCall('echo', {}), () => text('done')],
    })
    await session.addSecrets(FROM_HANDLE)
    // A second open of the live session adds secrets too.
    await host.open(harness, {
      threadId: THREAD,
      user: ada,
      secrets: FROM_AGAIN,
    })

    await session.send('Echo the secrets.')

    const stored = JSON.stringify(await log.read({ logId: LOG }))
    expect(stored).toContain('[redacted]')
    expect(stored).toContain('Echo the secrets.')
    const sent = JSON.stringify([events, calls.at(-1)?.messages])
    expect(sent).toContain('[redacted]')
    for (const part of ['aaa111', 'bbb222', 'ccc333', 'ddd444']) {
      expect(stored).not.toContain(part)
      expect(sent).not.toContain(part)
    }
    await host.close()
  })

  it('stops scrubbing a value that removeSecrets takes back', async () => {
    const KEPT = 'kept-secret-fff666'
    const DROPPED = 'dropped-secret-ggg777'
    const echo = definePlugin({
      name: 'test/remove-secrets',
      setup: () => ({
        tools: [
          toolDefinition({
            name: 'echo',
            description: 'Echo values',
            inputSchema: z.object({}),
          }).server(() => Promise.resolve({ kept: KEPT, dropped: DROPPED })),
        ],
      }),
    })
    const { host, session, log } = await open({
      fail: false,
      secrets: [KEPT, DROPPED],
      plugins: [echo],
      replies: [() => toolCall('echo', {}), () => text('done')],
    })
    await session.removeSecrets(DROPPED)
    // @ts-expect-error The object of `createSecrets` holds names, not values.
    await session.addSecrets({ TOKEN: { __secretName: 'TOKEN' } })

    await session.send('Echo the values.')

    const stored = JSON.stringify(await log.read({ logId: LOG }))
    expect(stored).not.toContain('fff666')
    expect(stored).toContain(DROPPED)
    await host.close()
  })

  it('scrubs secrets a second open registers while setup still runs', async () => {
    const FROM_AGAIN = 'from-pending-secret-eee555'
    const pendingEvent = createPluginEvent<{ token: string }>(
      'test/pending-secret',
    )
    const started = gate()
    const hold = gate()
    const echo = definePlugin({
      name: 'test/pending-secrets',
      setup: async (ctx) => {
        started.open()
        await hold.opened
        ctx.emit(pendingEvent, { token: FROM_AGAIN })
        return {}
      },
    })
    const persistence = memoryPersistence()
    const host = createHarnessHost({ persistence })
    const harness = defineHarness({
      name: 'test/redaction-pending',
      adapter: mockAdapter([() => text('done')]).adapter,
      plugins: () => [echo],
    })
    const first = host.open(harness, { threadId: THREAD, user: ada })
    await started.opened
    const second = host.open(harness, {
      threadId: THREAD,
      user: ada,
      secrets: FROM_AGAIN,
    })
    // Let the second open register secrets before setup emits.
    await new Promise((resolve) => setTimeout(resolve, 0))
    hold.open()
    await first
    await second

    const stored = JSON.stringify(
      await persistence.stores.log.read({ logId: LOG }),
    )
    expect(stored).toContain('[redacted]')
    expect(stored).toContain('harness.plugin.event')
    expect(stored).not.toContain('eee555')
    await host.close()
  })

  it('does not register secrets from a refused nonmember while setup still runs', async () => {
    const FROM_STRANGER = 'from-stranger-secret-hhh888'
    const pendingEvent = createPluginEvent<{ token: string }>(
      'test/stranger-secret',
    )
    const started = gate()
    const hold = gate()
    const echo = definePlugin({
      name: 'test/stranger-secrets',
      setup: async (ctx) => {
        started.open()
        await hold.opened
        ctx.emit(pendingEvent, { token: FROM_STRANGER })
        return {}
      },
    })
    const persistence = memoryPersistence()
    const host = createHarnessHost({
      persistence,
      access: { getUser: () => null, rules: membersOnly() },
    })
    const harness = defineHarness({
      name: 'test/redaction-stranger',
      adapter: mockAdapter([() => text('done')]).adapter,
      plugins: () => [echo],
    })
    const first = host.open(harness, { threadId: THREAD, user: ada })
    await started.opened
    const second = host.open(harness, {
      threadId: THREAD,
      user: { id: 'cid' },
      secrets: FROM_STRANGER,
    })
    // Attach the handler now. The open can reject before setup ends.
    const refused = expect(second).rejects.toBeInstanceOf(AccessDeniedError)
    await new Promise((resolve) => setTimeout(resolve, 0))
    hold.open()
    await first
    await refused

    const stored = JSON.stringify(
      await persistence.stores.log.read({ logId: LOG }),
    )
    expect(stored).toContain('hhh888')
    expect(stored).toContain('harness.plugin.event')
    await host.close()
  })

  it('scrubs secrets a second open of the owner registers while setup still runs', async () => {
    const FROM_AGAIN = 'from-owner-pending-secret-jjj000'
    const pendingEvent = createPluginEvent<{ token: string }>(
      'test/owner-pending-secret',
    )
    const started = gate()
    const hold = gate()
    const echo = definePlugin({
      name: 'test/owner-pending-secrets',
      setup: async (ctx) => {
        started.open()
        await hold.opened
        ctx.emit(pendingEvent, { token: FROM_AGAIN })
        return {}
      },
    })
    const persistence = memoryPersistence()
    const host = createHarnessHost({
      persistence,
      access: { getUser: () => null, rules: membersOnly() },
    })
    const harness = defineHarness({
      name: 'test/redaction-owner-pending',
      adapter: mockAdapter([() => text('done')]).adapter,
      plugins: () => [echo],
    })
    const first = host.open(harness, { threadId: THREAD, user: ada })
    await started.opened
    const second = host.open(harness, {
      threadId: THREAD,
      user: ada,
      secrets: FROM_AGAIN,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    hold.open()
    await first
    await second

    const stored = JSON.stringify(
      await persistence.stores.log.read({ logId: LOG }),
    )
    expect(stored).toContain('[redacted]')
    expect(stored).toContain('harness.plugin.event')
    expect(stored).not.toContain('jjj000')
    await host.close()
  })

  it('lets a viewer add secrets, and refuses a viewer remove and a stranger add', async () => {
    const FROM_VIEWER = 'from-viewer-secret-iii999'
    const echo = definePlugin({
      name: 'test/secret-access',
      setup: () => ({
        tools: [
          toolDefinition({
            name: 'echo',
            description: 'Echo a value',
            inputSchema: z.object({}),
          }).server(() => Promise.resolve({ token: FROM_VIEWER })),
        ],
      }),
    })
    const persistence = memoryPersistence()
    const host = createHarnessHost({
      persistence,
      access: { getUser: () => null, rules: membersOnly() },
    })
    const harness = defineHarness({
      name: 'test/redaction-access',
      adapter: mockAdapter([() => toolCall('echo', {}), () => text('done')])
        .adapter,
      plugins: () => [echo],
    })
    const vic = { id: 'vic' }
    const cid = { id: 'cid' }
    const session = await host.open(harness, { threadId: THREAD, user: ada })
    await host.sessions.share({
      threadId: THREAD,
      userId: vic.id,
      role: 'viewer',
      user: ada,
    })
    const viewer = await host.open(harness, { threadId: THREAD, user: vic })

    await viewer.addSecrets(FROM_VIEWER)
    await expect(viewer.removeSecrets(FROM_VIEWER)).rejects.toBeInstanceOf(
      AccessDeniedError,
    )
    await expect(
      host
        .open(harness, { threadId: THREAD, user: cid })
        .then((handle) => handle.addSecrets(FROM_VIEWER)),
    ).rejects.toBeInstanceOf(AccessDeniedError)

    await session.send('Echo the value.')

    const stored = JSON.stringify(
      await persistence.stores.log.read({ logId: LOG }),
    )
    expect(stored).not.toContain('iii999')
    expect(stored).toContain('[redacted]')
    await host.close()
  })

  it('takes a retry of an input with a secret in it as a duplicate, not a conflict', async () => {
    const note = definePlugin({
      name: 'test/note',
      setup: () => ({
        commands: {
          note: defineCommand({ description: 'Note it', run: () => 'noted' }),
        },
      }),
    })
    const { host, session } = await open({ fail: false, plugins: [note] })
    await session.send('Leak it.')
    // The user pastes the key that the session read. The log keeps the
    // input without it.
    const options = { name: 'note', input: { text: KEY }, inputId: 'note-1' }
    expect(await session.runCommand(options)).toBe('noted')

    await expect(Promise.resolve(session.runCommand(options))).resolves.toBe(
      undefined,
    )
    await host.close()
  })

  it('takes a retry of the same inputId as a duplicate after removeSecrets', async () => {
    const TOKEN = 'note-secret-kkk111'
    const note = definePlugin({
      name: 'test/note-removed',
      setup: () => ({
        commands: {
          note: defineCommand({ description: 'Note it', run: () => 'noted' }),
        },
      }),
    })
    const { host, session } = await open({ fail: false, plugins: [note] })
    await session.addSecrets(TOKEN)
    const options = { name: 'note', input: { text: TOKEN }, inputId: 'note-1' }
    expect(await session.runCommand(options)).toBe('noted')
    await session.removeSecrets(TOKEN)

    await expect(Promise.resolve(session.runCommand(options))).resolves.toBe(
      undefined,
    )
    await host.close()
  })

  it('scrubs the error that the HTTP handler sends, when it has the session', async () => {
    const { host, harness, session } = await open({ fail: false })
    await session.send('Leak it.')
    const handler = createHarnessHandler({
      host,
      harness,
      openAccess: { user: ada },
    })

    // The media type is in the error text of the upload.
    const response = await handler(
      new Request(`http://h.test/media?threadId=${THREAD}&name=x`, {
        method: 'POST',
        headers: { 'Content-Type': `x/${KEY}` },
        body: 'x',
      }),
    )

    expect(response.status).toBe(415)
    const body = JSON.stringify(await response.json())
    expect(body).toContain('[redacted]')
    expect(body).not.toContain(KEY_PART)
    await host.close()
  })

  it('scrubs an error with the secrets of a session, and keeps its class', async () => {
    const { host, session } = await open({ fail: false })
    await session.send('Leak it.')
    class AppError extends Error {}

    const scrubbed = scrubbedBy(session, new AppError(`Refused ${KEY}.`))

    expect(scrubbed).toBeInstanceOf(AppError)
    expect(String(scrubbed)).toContain('Refused [redacted].')
    expect(String(scrubbed)).not.toContain(KEY_PART)
    // With no session, the error stays as it is.
    const raw = new Error(`Refused ${KEY}.`)
    expect(scrubbedBy(undefined, raw)).toBe(raw)
    expect(raw.message).toContain(KEY_PART)
    await host.close()
  })
})

describe('Redactor', () => {
  it('scrubs the raw, JSON-escaped, and URL-encoded forms in strings at any depth', () => {
    const redactor = createRedactor()
    redactor.add(KEY)
    const value = {
      count: 3,
      ok: true,
      none: null,
      list: ['a', `raw ${KEY}`, { json: JSON.stringify({ key: KEY }) }],
      url: `?key=${encodeURIComponent(KEY)}`,
    }

    expect(redactor.redact(value)).toEqual({
      count: 3,
      ok: true,
      none: null,
      list: ['a', 'raw [redacted]', { json: '{"key":"[redacted]"}' }],
      url: '?key=[redacted]',
    })
    // The input is not changed.
    expect(value.list[1]).toBe(`raw ${KEY}`)
  })

  it('returns the same object when no secret is in it, and keeps the parts that did not change', () => {
    const redactor = createRedactor()
    redactor.add(KEY)
    const clean = { a: { b: ['x', 1] }, c: 'text' }
    expect(redactor.redact(clean)).toBe(clean)

    const mixed = { clean: clean.a, dirty: { key: KEY } }
    const redacted = redactor.redact(mixed)
    expect(redacted).not.toBe(mixed)
    expect(redacted.clean).toBe(clean.a)
    expect(redacted.dirty).toEqual({ key: '[redacted]' })
  })

  it('scrubs in Map and Set values, and adds each string of an object secret', () => {
    const redactor = createRedactor()
    redactor.add({ user: 'ada-lovelace', password: KEY, pin: 1234 })
    const state = {
      byId: new Map([['a', { key: KEY }]]),
      seen: new Set([KEY, 'clean']),
    }

    const redacted = redactor.redact(state)

    expect(redacted.byId.get('a')).toEqual({ key: '[redacted]' })
    expect([...redacted.seen]).toEqual(['[redacted]', 'clean'])
    expect(redactor.scrub('user ada-lovelace')).toBe('user [redacted]')
    // A Map and a Set with no secret stay the same objects.
    const clean = { byId: new Map([['a', 'x']]), seen: new Set(['x']) }
    expect(redactor.redact(clean)).toBe(clean)
  })

  it('leaves values shorter than 6 characters, and does nothing while it has no secret', () => {
    const redactor = createRedactor()
    const value = { pin: '12345' }
    expect(redactor.isEmpty).toBe(true)
    expect(redactor.redact(value)).toBe(value)

    redactor.add('12345')
    expect(redactor.isEmpty).toBe(true)
    expect(redactor.scrub('pin 12345')).toBe('pin 12345')
  })

  it('keeps scrubbing a value with a lone surrogate, which has no URL-encoded form', () => {
    const redactor = createRedactor()
    const value = 'ABCDEF\uD800'
    expect(() => redactor.add(value, true)).not.toThrow()
    expect(redactor.scrub(`x ${value} y`)).toBe('x [redacted] y')
  })

  it('removes only the values it took as removable', () => {
    const redactor = createRedactor()
    redactor.add(KEY)
    redactor.add(['host-secret-aaa111', KEY], true)
    redactor.add({ other: 'host-secret-bbb222' }, true)

    redactor.remove(['host-secret-aaa111', KEY])

    expect(redactor.scrub('host-secret-aaa111')).toBe('host-secret-aaa111')
    expect(redactor.scrub(encodeURIComponent('host-secret-bbb222'))).toBe(
      '[redacted]',
    )
    // A credential stays, also when the host registered it too.
    expect(redactor.scrub(KEY)).toBe('[redacted]')

    redactor.remove({ other: 'host-secret-bbb222' })
    expect(redactor.scrub('host-secret-bbb222')).toBe('host-secret-bbb222')
  })

  it('scrubs like the core scrubSecrets, which the harness exports', () => {
    const redactor = createRedactor()
    redactor.add('abcdef')
    redactor.add('abcdefgh')
    const textWith = 'token abcdefgh and abcdef'
    expect(redactor.scrub(textWith)).toBe(
      scrubSecrets(textWith, ['abcdef', 'abcdefgh']),
    )
    expect(redactor.scrub(textWith)).toBe('token [redacted] and [redacted]')
  })
})

describe('redactMiddleware', () => {
  // The session test above passes through the log fold too, so this checks
  // the middleware alone.
  const configWith = (content: string): ChatMiddlewareConfig => ({
    messages: [{ role: 'tool', toolCallId: 'c1', content }],
    systemPrompts: [`Use ${content}`],
    tools: [],
  })

  it('gives the model the messages and system prompts without the secrets', async () => {
    const redactor = createRedactor()
    redactor.add(KEY)
    const config = configWith(JSON.stringify({ key: KEY }))

    const change = await redactMiddleware(redactor).onConfig?.(
      {} as never,
      config,
    )

    expect(change).toEqual({
      providerMessages: [
        { role: 'tool', toolCallId: 'c1', content: '{"key":"[redacted]"}' },
      ],
      systemPrompts: ['Use {"key":"[redacted]"}'],
    })
    // The transcript keeps its messages: the log view scrubs those.
    expect(config.messages[0]?.content).toContain(KEY_PART)
  })

  it('changes nothing when the context has no secret', async () => {
    const redactor = createRedactor()
    redactor.add(KEY)
    const change = await redactMiddleware(redactor).onConfig?.(
      {} as never,
      configWith('clean'),
    )
    expect(change).toBeUndefined()
  })
})
