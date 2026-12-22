/**
 * End-to-end tests for sandbox CREATION / provisioning, observed through a fake
 * ACP agent running in a real local-process sandbox.
 *
 * `defineSandbox(...).ensure()` runs the real provider-agnostic bootstrap
 * (secrets → env, fileSkills + instructions → files, setup commands), so a
 * spawned harness genuinely sees the provisioned workspace. The fake agent
 * reports back what it observed; we assert on the translated stream.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { CapabilityRegistry, EventType } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { localProcessSandbox } from '@tanstack/ai-sandbox-local-process'
import {
  SandboxCapability,
  bearer,
  createSecrets,
  defineSandbox,
  defineWorkspace,
  fileSkill,
  gitSkill,
  mcpSkill,
  provideWorkspaceProjection,
} from '@tanstack/ai-sandbox'
import { acpCompatibleText } from '../src/index'
import {
  projectAcpWorkspace,
  workspaceMcpServers,
} from '../src/adapters/projection'
import type {
  AdapterYieldChunk,
  CapabilityContext,
  ModelMessage,
} from '@tanstack/ai'
import type {
  SandboxHandle,
  SecretRef,
  WorkspaceProjection,
} from '@tanstack/ai-sandbox'

const require = createRequire(import.meta.url)
const SDK_URL = pathToFileURL(require.resolve('@agentclientprotocol/sdk')).href

/** Reports the env/files it sees and records newSession params (mcpServers). */
const PROBE_AGENT = `
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(SDK_URL)}
import { Readable, Writable } from 'node:stream'
import { writeFileSync, readFileSync } from 'node:fs'

const readSafe = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))

agent()
  .onRequest(methods.agent.initialize, async () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, async ({ params }) => {
    writeFileSync('acp-session.json', JSON.stringify(params))
    return { sessionId: 'sess-1' }
  })
  .onRequest(methods.agent.session.load, async () => ({}))
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const report = [
      'SECRET=' + (process.env.TEST_SECRET ?? ''),
      'STYLE=' + readSafe('STYLE.md'),
      'AGENTS=' + readSafe('AGENTS.md'),
      'SETUP=' + readSafe('setup-marker.txt'),
    ].join('\\n')
    await client.notify(methods.client.session.update, {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: report } },
    })
    return { stopReason: 'end_turn' }
  })
  .onNotification(methods.agent.session.cancel, () => {})
  .connect(stream)
`

/** Requests permission for a dangerous tool and reports the chosen optionId. */
const PERMISSION_AGENT = `
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(SDK_URL)}
import { Readable, Writable } from 'node:stream'

const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))

agent()
  .onRequest(methods.agent.initialize, async () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, async () => ({ sessionId: 'sess-1' }))
  .onRequest(methods.agent.session.load, async () => ({}))
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const res = await client.request(methods.client.session.requestPermission, {
      sessionId: params.sessionId,
      toolCall: { toolCallId: 't1', title: 'rm -rf /', kind: 'execute', status: 'pending' },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    })
    const prompt = params.prompt.map((block) => block.text ?? '').join('')
    await client.notify(methods.client.session.update, {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OUTCOME=' + JSON.stringify(res.outcome) + ' PROMPT=' + prompt } },
    })
    return { stopReason: 'end_turn' }
  })
  .onNotification(methods.agent.session.cancel, () => {})
  .connect(stream)
`

const baseDir = path.join(os.tmpdir(), `tanstack-ai-acp-prov-${Date.now()}`)
// No removeOnDestroy: destroying a sandbox right after killing its agent races
// the OS releasing the dir (EBUSY on Windows). Clean the whole tree once at the
// end instead, with retries for any lingering handle.
const provider = localProcessSandbox({ baseDir })

afterAll(async () => {
  await fsp.rm(baseDir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  })
})

const noopLogger = resolveDebugOption(false)

function ctxWith(
  handle: SandboxHandle,
  projection?: WorkspaceProjection,
): CapabilityContext {
  const [, provideSandbox] = SandboxCapability
  const ctx: CapabilityContext = { capabilities: new CapabilityRegistry() }
  provideSandbox(ctx, handle)
  if (projection) provideWorkspaceProjection(ctx, projection)
  return ctx
}

async function collect(
  stream: AsyncIterable<AdapterYieldChunk>,
): Promise<Array<AdapterYieldChunk>> {
  const out: Array<AdapterYieldChunk> = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

function textOf(chunks: Array<AdapterYieldChunk>): string {
  return chunks
    .filter((c) => c.type === EventType.TEXT_MESSAGE_CONTENT)
    .map((c) => c.delta)
    .join('')
}

const probe = (skillsDir?: string) =>
  acpCompatibleText('probe', {
    name: 'probe',
    command: () => 'node probe-agent.mjs',
    ...(skillsDir !== undefined ? { skillsDir } : {}),
  })

describe('sandbox provisioning observed by a fake ACP agent', () => {
  it('injects secrets, writes file skills + instructions, and runs setup', async () => {
    const def = defineSandbox({
      id: 'prov-all',
      provider,
      workspace: defineWorkspace({
        source: { type: 'none' },
        secrets: createSecrets({ TEST_SECRET: 'sk-unique-123' }),
        instructions: 'Always be terse.',
        skills: [fileSkill({ path: 'STYLE.md', content: 'two-space indent' })],
        setup: ['echo ran > setup-marker.txt'],
      }),
    })
    const handle = await def.ensure({ threadId: 't1', runId: 'r1' })
    await handle.fs.write('/workspace/probe-agent.mjs', PROBE_AGENT)

    // Direct creation assertions (independent of the agent).
    expect(await handle.fs.read('/workspace/STYLE.md')).toBe('two-space indent')
    expect(await handle.fs.read('/workspace/AGENTS.md')).toContain('terse')
    const env = await handle.process.exec('printf %s "$TEST_SECRET"')
    expect(env.stdout).toContain('sk-unique-123')

    // The agent, spawned into the provisioned sandbox, sees all of it.
    const chunks = await collect(
      probe().chatStream({
        threadId: 'thread-1',
        model: 'probe',
        messages: [{ role: 'user', content: 'report' }],
        logger: noopLogger,
        capabilities: ctxWith(handle),
      }),
    )
    const report = textOf(chunks)
    expect(report).toContain('SECRET=sk-unique-123')
    expect(report).toContain('STYLE=two-space indent')
    expect(report).toContain('AGENTS=Always be terse.')
    expect(report).toContain('SETUP=ran')

    await def.destroy({ threadId: 't1', runId: 'r1' })
  })
})

describe('permission modes (the acpCompatible guardrail surface)', () => {
  async function runPermission(opts: {
    permissionMode?: 'default' | 'acceptEdits' | 'bypassPermissions'
    permissions?: 'headless' | 'interactive'
    approvals?: ReadonlyMap<string, boolean>
    messages?: Array<ModelMessage>
  }): Promise<Array<AdapterYieldChunk>> {
    const sbx = await provider.create({})
    await sbx.fs.write('/workspace/perm-agent.mjs', PERMISSION_AGENT)
    const adapter = acpCompatibleText('probe', {
      name: 'probe',
      command: () => 'node perm-agent.mjs',
      ...(opts.permissionMode ? { permissionMode: opts.permissionMode } : {}),
      ...(opts.permissions ? { permissions: opts.permissions } : {}),
    })
    const chunks = await collect(
      adapter.chatStream({
        threadId: 'thread-1',
        runId: 'run-1',
        model: 'probe',
        messages: opts.messages ?? [{ role: 'user', content: 'go' }],
        logger: noopLogger,
        capabilities: ctxWith(sbx),
        ...(opts.approvals !== undefined && { approvals: opts.approvals }),
      }),
    )
    await sbx.destroy()
    return chunks
  }

  it('bypassPermissions auto-approves the tool', async () => {
    const report = textOf(
      await runPermission({ permissionMode: 'bypassPermissions' }),
    )
    expect(report).toContain('"optionId":"allow"')
  })

  it('default rejects a non-bridged tool', async () => {
    const report = textOf(await runPermission({ permissionMode: 'default' }))
    expect(report).toContain('"optionId":"reject"')
  })

  it('interactive emits an approval-requested event and a pending row for ask prompts', async () => {
    const chunks = await runPermission({
      permissions: 'interactive',
      permissionMode: 'default',
    })
    expect(chunks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: EventType.CUSTOM,
          name: 'approval-requested',
          value: expect.objectContaining({
            approvalId: 'probe:tool:["execute","rm -rf /",[]]',
            title: 'rm -rf /',
          }),
        }),
      ]),
    )
    expect(chunks).toEqual(
      expect.arrayContaining([
        {
          type: 'ACTIVITY_SNAPSHOT',
          messageId: 'sandbox.approval:probe:tool:["execute","rm -rf /",[]]',
          activityType: 'sandbox.approval',
          content: {
            approvalId: 'probe:tool:["execute","rm -rf /",[]]',
            title: 'rm -rf /',
            status: 'pending',
            detail: { provider: 'probe' },
          },
          replace: true,
          timestamp: expect.any(Number),
          metadata: {
            tanstack: { model: 'probe', threadId: 'thread-1', runId: 'run-1' },
          },
        },
      ]),
    )
  })

  it('interactive sets the row to granted right after RUN_STARTED on the next run', async () => {
    const chunks = await runPermission({
      permissions: 'interactive',
      permissionMode: 'default',
      approvals: new Map([['probe:tool:["execute","rm -rf /",[]]', true]]),
    })
    expect(chunks.slice(0, 2)).toEqual([
      expect.objectContaining({ type: 'RUN_STARTED' }),
      {
        type: 'ACTIVITY_DELTA',
        messageId: 'sandbox.approval:probe:tool:["execute","rm -rf /",[]]',
        activityType: 'sandbox.approval',
        patch: [{ op: 'replace', path: '/status', value: 'granted' }],
        timestamp: expect.any(Number),
        metadata: {
          tanstack: { threadId: 'thread-1', runId: 'run-1' },
        },
      },
    ])
  })

  it('yields the pending row when the permission callback runs', async () => {
    const chunks = await runPermission({
      permissions: 'interactive',
      permissionMode: 'default',
    })
    const snapshot = chunks.findIndex(
      (chunk) =>
        chunk.type === EventType.ACTIVITY_SNAPSHOT &&
        chunk.activityType === 'sandbox.approval',
    )
    const finished = chunks.findIndex(
      (chunk) => chunk.type === EventType.RUN_FINISHED,
    )
    expect(snapshot).toBeGreaterThan(-1)
    expect(finished).toBeGreaterThan(-1)
    expect(snapshot).toBeLessThan(finished)
  })

  // `respondToSandboxApproval` starts a run with no new user message.
  it('interactive continues a run that only answers an approval', async () => {
    const chunks = await runPermission({
      permissions: 'interactive',
      permissionMode: 'default',
      approvals: new Map([['probe:tool:["execute","rm -rf /",[]]', true]]),
      messages: [
        { role: 'user', content: 'go' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 't1',
              type: 'function',
              function: { name: 'execute', arguments: '{}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 't1', content: 'rejected' },
      ],
    })
    expect(
      chunks.find((chunk) => chunk.type === EventType.RUN_ERROR),
    ).toBeUndefined()
    expect(textOf(chunks)).toContain(
      'The user answered your approval requests. Continue the task.',
    )
  })
})

describe('workspace skill projection', () => {
  it('passes workspace MCP skills through ACP newSession (native, resolved)', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write('/workspace/probe-agent.mjs', PROBE_AGENT)

    const projection: WorkspaceProjection = {
      skills: [
        mcpSkill('weather', {
          url: 'https://mcp.example/weather',
          headers: {
            Authorization: bearer({ __secretName: 'W' }),
          },
        }),
      ],
      plugins: [],
      resolveSecret: (ref) => (ref.__secretName === 'W' ? 'sk-weather' : ''),
      markerPath: '/workspace/.tanstack-projected',
      root: '/workspace',
    }

    await collect(
      probe().chatStream({
        threadId: 'thread-1',
        model: 'probe',
        messages: [{ role: 'user', content: 'report' }],
        logger: noopLogger,
        capabilities: ctxWith(sbx, projection),
      }),
    )

    const session: {
      mcpServers?: Array<{
        name: string
        headers?: Array<{ name: string; value: string }>
      }>
    } = JSON.parse(await sbx.fs.read('/workspace/acp-session.json'))
    const weather = session.mcpServers?.find((s) => s.name === 'weather')
    expect(weather).toBeDefined()
    expect(weather?.headers).toContainEqual({
      name: 'Authorization',
      value: 'Bearer sk-weather',
    })
    await sbx.destroy()
  })

  it('links a gitSkill clone into the configured skillsDir', async () => {
    const sbx = await provider.create({})
    // Stand in for a cloned gitSkill repo (bootstrap normally clones it).
    await sbx.fs.write('/workspace/.tanstack-skills/my-skill/SKILL.md', 'hi')

    const projection: WorkspaceProjection = {
      skills: [
        gitSkill({
          repo: 'owner/my-skill',
          into: '/workspace/.tanstack-skills/my-skill',
        }),
      ],
      plugins: [],
      resolveSecret: () => '',
      markerPath: '/workspace/.tanstack-projected',
      root: '/workspace',
    }

    await projectAcpWorkspace(sbx, projection, {
      skillsDir: '.pi/skills',
      harnessName: 'pi',
    })

    expect(await sbx.fs.read('/workspace/.pi/skills/my-skill/SKILL.md')).toBe(
      'hi',
    )
    await sbx.destroy()
  })

  // Nested packs (skills/foo/SKILL.md) must be copied by the skill folder
  // name, not the clone basename. Issue #1081 item 3.
  it('copies each nested SKILL.md folder by its skill name', async () => {
    const sbx = await provider.create({})
    await sbx.fs.write(
      '/workspace/.tanstack-skills/skills-pack/skills/foo/SKILL.md',
      'foo-skill',
    )
    await sbx.fs.write(
      '/workspace/.tanstack-skills/skills-pack/skills/bar/SKILL.md',
      'bar-skill',
    )

    const projection: WorkspaceProjection = {
      skills: [
        gitSkill({
          repo: 'owner/skills-pack',
          into: '/workspace/.tanstack-skills/skills-pack',
        }),
      ],
      plugins: [],
      resolveSecret: () => '',
      markerPath: '/workspace/.tanstack-projected-nested',
      root: '/workspace',
    }

    await projectAcpWorkspace(sbx, projection, {
      skillsDir: '.pi/skills',
      harnessName: 'pi',
    })

    expect(await sbx.fs.read('/workspace/.pi/skills/foo/SKILL.md')).toBe(
      'foo-skill',
    )
    expect(await sbx.fs.read('/workspace/.pi/skills/bar/SKILL.md')).toBe(
      'bar-skill',
    )
    expect(await sbx.fs.exists('/workspace/.pi/skills/skills-pack')).toBe(false)
    await sbx.destroy()
  })
})

describe('workspaceMcpServers', () => {
  it('resolves secret + bearer + plain headers', () => {
    const projection = {
      skills: [
        mcpSkill('s', {
          url: 'https://x',
          headers: {
            A: 'plain',
            B: bearer({ __secretName: 'TOK' }),
            C: { __secretName: 'KEY' },
          },
        }),
      ],
      plugins: [],
      resolveSecret: (ref: SecretRef) =>
        ref.__secretName === 'TOK'
          ? 'tok'
          : ref.__secretName === 'KEY'
            ? 'key'
            : '',
      markerPath: '/m',
      root: '/workspace',
    } satisfies WorkspaceProjection
    const server = workspaceMcpServers(projection)[0]
    if (server === undefined) throw new Error('expected one MCP server')
    expect(server.url).toBe('https://x')
    expect(server.headers).toEqual([
      { name: 'A', value: 'plain' },
      { name: 'B', value: 'Bearer tok' },
      { name: 'C', value: 'key' },
    ])
  })
})
