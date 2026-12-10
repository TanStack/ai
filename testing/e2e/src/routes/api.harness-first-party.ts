import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { createFileRoute } from '@tanstack/react-router'
import { codeMode } from '@tanstack/ai-code-mode/harness'
import { defineAgent, keyedAdapter, toolDefinition } from '@tanstack/ai'
import {
  createHarnessHost,
  defineHarness,
  definePlugin,
} from '@tanstack/ai-harness'
import {
  TitleFailed,
  goal,
  permissions,
  providerKeys,
  selectGoal,
  title,
} from '@tanstack/ai-harness/plugins'
import {
  WorkspaceHooks,
  workspaceTools,
} from '@tanstack/ai-harness/plugins/coding'
import { agents, projectInstructions } from '@tanstack/ai-harness/plugins/node'
import { codexPlanLogin } from '@tanstack/ai-codex'
import { codexByok } from '@tanstack/ai-codex/byok'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { openaiByok } from '@tanstack/ai-openai/byok'
import { memoryPersistence } from '@tanstack/ai-persistence'
import { z } from 'zod'
import type { IsolateDriver } from '@tanstack/ai-code-mode'
import type { AnyTextAdapter } from '@tanstack/ai'
import type { AuthRequest, HarnessHost } from '@tanstack/ai-harness'
import { LLMOCK_DEFAULT_BASE, createTextAdapter } from '@/lib/providers'

const run = promisify(execFile)

/**
 * `agents()`: the first turn runs with the default `build` agent. `/agent
 * brief` switches to an agent with `steps: 1`. Its turn calls `lookup` once,
 * then the step limit makes the last call without tools. The spec reads the
 * model calls in aimock's journal.
 */
async function agentProfiles(host: HarnessHost, model: () => AnyTextAdapter) {
  const lookup = toolDefinition({
    name: 'lookup',
    description: 'Look up a fact',
    inputSchema: z.object({}),
  }).server(async () => 'A fact.')
  const session = await host.open(
    defineHarness({
      name: 'e2e/harness-agents',
      adapter: model(),
      tools: [lookup],
      plugins: () => [
        agents({
          adapter: () => model(),
          agents: [
            {
              name: 'brief',
              description: 'Answers after one tool step',
              mode: 'primary',
              system: 'You are the brief agent.',
              steps: 1,
            },
          ],
        }),
      ],
    }),
    {
      threadId: 'e2e-agents',
    },
  )
  const first = (await session.send('[first-party-agents] first')).text
  const switched = await session.runCommand({ name: 'agent', input: 'brief' })
  const second = (await session.send('[first-party-agents] second')).text
  return { first, switched, second }
}

/**
 * `permissions()` in `plan` mode: the main model starts the `writer`
 * subagent, and the subagent's `write_file` call does not run.
 */
async function planSubagent(host: HarnessHost, model: () => AnyTextAdapter) {
  let writes = 0
  const results: Array<unknown> = []
  // A fake write_file, so a failing test changes no files.
  const writeFile = toolDefinition({
    name: 'write_file',
    description: 'Write a file',
    inputSchema: z.object({ path: z.string() }),
  }).server(async () => {
    writes += 1
    return { written: true }
  })
  const writer = defineAgent({
    name: 'writer',
    description: 'Writes files',
    run: (ctx) =>
      ctx.chat({
        adapter: model(),
        messages: [
          { role: 'user', content: '[first-party-plan-writer] write x.txt' },
        ],
        tools: [writeFile],
        middleware: [
          {
            name: 'e2e/tool-results',
            onAfterToolCall: (_ctx, info) => {
              results.push(info.result)
            },
          },
        ],
        stream: false,
      }),
  })
  const session = await host.open(
    defineHarness({
      name: 'e2e/harness-plan',
      adapter: model(),
      subagents: { agents: [writer] },
      plugins: () => [
        permissions({
          rules: [{ tool: 'write_file', decision: 'ask', kind: 'edit' }],
        }),
      ],
    }),
    {
      threadId: 'e2e-plan',
    },
  )
  await session.runCommand({ name: 'mode', input: 'plan' })
  const turn = await session.send('[first-party-plan] write x.txt')
  return { writes, results, text: turn.text }
}

/**
 * `projectInstructions()` in a new git repository on the branch `e2e-env`.
 * Returns the folder and the platform, so the spec can find the environment
 * block in the system prompt of the model call.
 */
async function environmentPrompt(
  host: HarnessHost,
  model: () => AnyTextAdapter,
) {
  const root = await mkdtemp(join(tmpdir(), 'e2e-env-'))
  try {
    // The branch line needs a commit.
    await run('git', ['init', '-q', '-b', 'e2e-env'], { cwd: root })
    await run(
      'git',
      [
        '-c',
        'user.name=e2e',
        '-c',
        'user.email=e2e@example.com',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'init',
      ],
      { cwd: root },
    )
    const session = await host.open(
      defineHarness({
        name: 'e2e/harness-env',
        adapter: model(),
        plugins: () => [projectInstructions({ root })],
      }),
      {
        threadId: 'e2e-env',
      },
    )
    const turn = await session.send('[first-party-env] where am i')
    return { root, platform: process.platform, text: turn.text }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** `title()`: the first turn names the session in the session index. */
async function sessionTitle(
  host: HarnessHost,
  model: () => AnyTextAdapter,
  titleModel: AnyTextAdapter,
) {
  const failures: Array<string> = []
  const listener = definePlugin({
    name: 'e2e/title-failures',
    setup: (ctx) => {
      ctx.on(TitleFailed, (failure) => failures.push(failure.message))
    },
  })
  const session = await host.open(
    defineHarness({
      name: 'e2e/harness-title',
      adapter: model(),
      plugins: () => [listener, title({ adapter: titleModel })],
    }),
    {
      threadId: 'e2e-title',
    },
  )
  const turn = await session.send('[first-party-title] plan a trip to Rome')
  const deadline = Date.now() + 5_000
  let entry = await host.sessions.get({ threadId: 'e2e-title' })
  while (!entry?.title && failures.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    entry = await host.sessions.get({ threadId: 'e2e-title' })
  }
  return { text: turn.text, title: entry?.title, failures }
}

/**
 * `projectInstructions()` and a write: the model creates a file in `src/`
 * without reading anything there. Returns the tool result of the write.
 */
async function instructionsAfterWrite(
  host: HarnessHost,
  model: () => AnyTextAdapter,
) {
  const root = await mkdtemp(join(tmpdir(), 'e2e-instructions-write-'))
  try {
    await writeFile(join(root, 'AGENTS.md'), 'Root rule.')
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'src', 'AGENTS.md'), 'Tests in src use vitest.')
    const session = await host.open(
      defineHarness({
        name: 'e2e/harness-instructions-write',
        adapter: model(),
        plugins: () => [
          workspaceTools({ root, editStyle: 'edit' }),
          projectInstructions({ root, env: false }),
        ],
      }),
      {
        threadId: 'e2e-instructions-write',
      },
    )
    const turn = await session.send(
      '[first-party-instructions-write] add a test',
    )
    const writeResult = (await session.transcript()).find(
      (message) => message.role === 'tool',
    )?.content
    return { text: turn.text, writeResult }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/**
 * `workspaceTools()` with the `patch` tool, and a plugin with an
 * `afterRemove` hook: the model deletes old.txt and moves from.txt to
 * to.txt. Returns the files that the hook saw, the tool result of the patch,
 * and the files left.
 */
async function patchRemove(host: HarnessHost, model: () => AnyTextAdapter) {
  const root = await mkdtemp(join(tmpdir(), 'e2e-patch-remove-'))
  const removed: Array<string> = []
  try {
    await writeFile(join(root, 'old.txt'), 'old\n')
    await writeFile(join(root, 'from.txt'), 'from\n')
    const session = await host.open(
      defineHarness({
        name: 'e2e/harness-patch-remove',
        adapter: model(),
        plugins: () => [
          workspaceTools({ root, editStyle: 'patch' }),
          definePlugin({
            name: 'e2e/remove-index',
            setup: () => ({
              contribute: [
                WorkspaceHooks.item({
                  afterRemove: async (path) => {
                    removed.push(basename(path))
                    return `Dropped ${basename(path)} from the index.`
                  },
                }),
              ],
            }),
          }),
        ],
      }),
      {
        threadId: 'e2e-patch-remove',
      },
    )
    const turn = await session.send('[first-party-patch-remove] clean up')
    const patchResult = (await session.transcript()).find(
      (message) => message.role === 'tool',
    )?.content
    const files = (await readdir(root)).sort()
    return { text: turn.text, removed, patchResult, files }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/**
 * `title()` and a rename: the user names the session while the title call
 * runs. The title call waits until the rename is saved, and the scenario
 * returns the title once the plugin wrote its own.
 */
async function sessionTitleRename(
  model: () => AnyTextAdapter,
  titleModel: AnyTextAdapter,
) {
  let titleCallStarted = () => {}
  const started = new Promise<void>((resolve) => {
    titleCallStarted = resolve
  })
  let answer = () => {}
  const answered = new Promise<void>((resolve) => {
    answer = resolve
  })
  const heldTitleModel = new Proxy(titleModel, {
    get(target, key) {
      if (key === 'chatStream') {
        return async function* (
          options: Parameters<AnyTextAdapter['chatStream']>[0],
        ) {
          titleCallStarted()
          await answered
          yield* target.chatStream(options)
        }
      }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })

  // The first read of the index entry after the title call answered is the
  // plugin's write.
  const persistence = memoryPersistence()
  const { sessions } = persistence.stores
  let isAnswered = false
  let titleWriteStarted = () => {}
  const writing = new Promise<void>((resolve) => {
    titleWriteStarted = resolve
  })
  const getVersioned = sessions.getVersioned.bind(sessions)
  sessions.getVersioned = (key) => {
    if (isAnswered) titleWriteStarted()
    return getVersioned(key)
  }

  const harness = defineHarness({
    name: 'e2e/harness-title-rename',
    adapter: model(),
    plugins: () => [title({ adapter: heldTitleModel })],
  })
  const host = createHarnessHost({ persistence })
  try {
    const threadId = 'e2e-title-rename'
    const session = await host.open(harness, { threadId })
    await session.send('[first-party-title] plan a trip to Rome')
    await started
    await host.sessions.update({
      harness,
      threadId,
      update: { title: 'My Rome plan' },
    })
    isAnswered = true
    answer()
    await writing
    // Writes to one entry run one at a time, so this one ends after the
    // plugin's write.
    await host.sessions.update({ harness, threadId, update: () => undefined })
    return { title: (await host.sessions.get({ threadId }))?.title }
  } finally {
    await host.close()
  }
}

/** The key that the user pastes in the `provider-keys` scenario. */
const USER_KEY = 'sk-e2e-user-key-7f3a'

/**
 * `providerKeys()`: `/connect:openai` asks for the key as a secret question,
 * saves the answer, and the next turn builds the model adapter with that key.
 */
async function connectedKey(host: HarnessHost, testId: string | undefined) {
  // The keys the adapter is built with. aimock's journal redacts the
  // authorization header, so the spec reads them here.
  const keysUsed: Array<string> = []
  const gpt = keyedAdapter(openaiByok, (key) => {
    keysUsed.push(key)
    return createOpenaiChat('gpt-6.1-sol', key, {
      baseURL: `${LLMOCK_DEFAULT_BASE}/v1`,
      ...(testId ? { defaultHeaders: { 'X-Test-Id': testId } } : {}),
    })
  })
  const session = await host.open(
    defineHarness({
      name: 'e2e/harness-provider-keys',
      adapter: gpt,
      plugins: () => [providerKeys({ providers: [openaiByok] })],
    }),
    {
      threadId: 'e2e-keys',
      user: { id: 'ada' },
    },
  )
  const connecting = session.runCommand({ name: 'connect:openai' })
  const deadline = Date.now() + 5_000
  while (
    session.snapshot().pendingWaits.length === 0 &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const [question] = session.snapshot().pendingWaits
  // Without a question, `connecting` never settles: fail now.
  if (!question) throw new Error('/connect:openai asked no question.')
  await session.answer({ questionId: question.waitId, value: USER_KEY })
  const connected = await connecting
  const turn = await session.send('[first-party-keys] hello')
  return {
    secret: question.secret ?? false,
    connected,
    text: turn.text,
    key: USER_KEY,
    usedUserKey: keysUsed.includes(USER_KEY),
  }
}

/**
 * `providerKeys()` with a plan `login`: `/connect:codex` runs the fake
 * `codex` CLI of `fixtures/fake-codex-login.mjs` in a temporary
 * `CODEX_HOME`. The route keeps the device URL and code of the
 * `authRequired` event, then runs `/keys`.
 */
async function planConnect(host: HarnessHost, model: () => AnyTextAdapter) {
  const codexHome = await mkdtemp(join(tmpdir(), 'e2e-codex-home-'))
  // The dev server runs in testing/e2e, as for `./fixtures/recorded`.
  const fakeCli = join(process.cwd(), 'fixtures', 'fake-codex-login.mjs')
  try {
    const codex = {
      ...codexByok,
      login: codexPlanLogin({
        executable: [process.execPath, fakeCli],
        env: { CODEX_HOME: codexHome },
      }),
    }
    const session = await host.open(
      defineHarness({
        name: 'e2e/harness-plan-connect',
        // No turn runs, so the model gets no call.
        adapter: model(),
        plugins: () => [providerKeys({ providers: [codex] })],
      }),
      {
        threadId: 'e2e-plan-connect',
        user: { id: 'ada' },
      },
    )
    const auth: Array<AuthRequest> = []
    const stop = session.onAuthRequired(({ operationId: _, ...request }) =>
      auth.push(request),
    )
    const connected = await session.runCommand({ name: 'connect:codex' })
    stop()
    const keys = await session.runCommand({ name: 'keys' })
    return { auth, connected, keys }
  } finally {
    await rm(codexHome, { recursive: true, force: true })
  }
}

/**
 * `goal()`: `/goal` starts a turn, the judge says that the goal is met, and
 * no next turn starts.
 */
async function goalLoop(
  host: HarnessHost,
  model: () => AnyTextAdapter,
  judgeModel: AnyTextAdapter,
) {
  const session = await host.open(
    defineHarness({
      name: 'e2e/harness-goal',
      adapter: model(),
      plugins: () => [goal({ judge: judgeModel })],
    }),
    {
      threadId: 'e2e-goal',
    },
  )
  await session.runCommand({
    name: 'goal',
    input: '[first-party-goal] finish the report',
  })
  const deadline = Date.now() + 10_000
  while (
    selectGoal(session.snapshot())?.status !== 'met' &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return {
    goal: selectGoal(session.snapshot()),
    shown: await session.runCommand({ name: 'goal' }),
  }
}

/**
 * `codeMode()` from `@tanstack/ai-code-mode/harness`: the safe `list_issues`
 * tool leaves the tool list and becomes `external_list_issues` in the code
 * mode prompt. The model answers with text, so no program runs and the
 * driver is never used. The spec reads the request in aimock's journal.
 */
async function codeModeTools(host: HarnessHost, model: () => AnyTextAdapter) {
  const listIssues = toolDefinition({
    name: 'list_issues',
    description: 'List the open issues',
    inputSchema: z.object({}),
  }).server(async () => [{ id: 'ENG-1', title: 'Fix login' }])
  const session = await host.open(
    defineHarness({
      name: 'e2e/harness-code-mode',
      adapter: model(),
      tools: [listIssues],
      plugins: () => [
        codeMode({
          driver: {
            createContext: () =>
              Promise.reject(new Error('This scenario runs no program.')),
          },
        }),
      ],
    }),
    {
      threadId: 'e2e-code-mode',
    },
  )
  const turn = await session.send('[first-party-code-mode] which tools')
  return { text: turn.text }
}

/**
 * An isolate with one fixed program. For any code, it reads notes.txt, then
 * changes `hello` to `hello world`, through the bindings, as the code of the
 * `[first-party-code-mode-edit]` fixture does. A real driver runs the code.
 */
const notesDriver: IsolateDriver = {
  createContext: async ({ bindings }) => ({
    execute: async <T>() => {
      const value = {
        read: await bindings.external_read_file.execute({ path: 'notes.txt' }),
        edit: await bindings.external_edit_file.execute({
          path: 'notes.txt',
          old: 'hello',
          new: 'hello world',
        }),
      }
      // The caller picks T. This program returns what the calls returned.
      return { success: true, value: value as T }
    },
    dispose: async () => {},
  }),
}

/**
 * `codeMode()` with the coding tools of `workspaceTools()`: the program of
 * `notesDriver` reads notes.txt, which the rules allow, and edits it, which
 * asks. The edit waits as a question, and the turn stays open. The route
 * answers `once`, and the edit runs. Returns notes.txt before and after the
 * answer.
 */
async function codeModeEdit(host: HarnessHost, model: () => AnyTextAdapter) {
  const root = await mkdtemp(join(tmpdir(), 'e2e-code-mode-'))
  const notes = () => readFile(join(root, 'notes.txt'), 'utf8')
  try {
    await writeFile(join(root, 'notes.txt'), 'hello\n')
    const session = await host.open(
      defineHarness({
        name: 'e2e/harness-code-mode-edit',
        adapter: model(),
        plugins: () => [
          // The program calls edit_file, so the edit style must not depend
          // on the model.
          workspaceTools({ root, editStyle: 'edit' }),
          permissions({ root }),
          codeMode({
            driver: notesDriver,
            include: (tool) =>
              tool.name === 'read_file' || tool.name === 'edit_file',
          }),
        ],
      }),
      {
        threadId: 'e2e-code-mode-edit',
      },
    )
    // Do not await the turn: it ends only after the answer.
    const turn = session.send('[first-party-code-mode-edit] edit notes.txt')
    const questionOf = () =>
      session.snapshot().pendingWaits.find((wait) => wait.kind === 'question')
    const deadline = Date.now() + 10_000
    while (!questionOf() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const question = questionOf()
    // Without a question, nothing can approve the edit: fail now.
    if (!question) throw new Error('The edit in the program asked no question.')
    const before = await notes()
    await session.answer({ questionId: question.waitId, value: 'once' })
    const { text } = await turn
    return { question: question.message, before, after: await notes(), text }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/**
 * First-party harness plugins, one scenario per request:
 * `?scenario=agents|plan-subagent|env|instructions-write|patch-remove|title|title-rename|goal|provider-keys|plan-connect|code-mode|code-mode-edit&testId=...`.
 * The models are OpenAI adapters against aimock.
 */
export const Route = createFileRoute('/api/harness-first-party')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const params = new URL(request.url).searchParams
        const scenario = params.get('scenario')
        const testId = params.get('testId') ?? undefined
        const model = () =>
          createTextAdapter('openai', 'gpt-5.5', undefined, testId).adapter
        // The small model of the title and of the goal judge.
        const nano = () =>
          createTextAdapter('openai', 'gpt-5.4-nano', undefined, testId).adapter
        const host = createHarnessHost({ persistence: memoryPersistence() })
        try {
          switch (scenario) {
            case 'agents':
              return Response.json(await agentProfiles(host, model))
            case 'plan-subagent':
              return Response.json(await planSubagent(host, model))
            case 'env':
              return Response.json(await environmentPrompt(host, model))
            case 'instructions-write':
              return Response.json(await instructionsAfterWrite(host, model))
            case 'patch-remove':
              return Response.json(await patchRemove(host, model))
            case 'title':
              return Response.json(await sessionTitle(host, model, nano()))
            case 'title-rename':
              return Response.json(await sessionTitleRename(model, nano()))
            case 'provider-keys':
              return Response.json(await connectedKey(host, testId))
            case 'plan-connect':
              return Response.json(await planConnect(host, model))
            case 'goal':
              return Response.json(await goalLoop(host, model, nano()))
            case 'code-mode':
              return Response.json(await codeModeTools(host, model))
            case 'code-mode-edit':
              return Response.json(await codeModeEdit(host, model))
            default:
              return Response.json(
                { error: `Unknown scenario ${scenario}` },
                { status: 400 },
              )
          }
        } catch (error) {
          return Response.json({
            error: error instanceof Error ? error.message : String(error),
          })
        } finally {
          await host.close()
        }
      },
    },
  },
})
