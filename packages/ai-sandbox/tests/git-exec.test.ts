import { describe, expect, it } from 'vitest'
import { createExecBackedGit } from '../src/git-exec'
import type {
  ExecResult,
  ProcessOptions,
  SandboxProcess,
} from '../src/contracts'

interface ExecCall {
  command: string
  options?: ProcessOptions
}

function recordingProcess(stdout = ''): {
  process: SandboxProcess
  calls: Array<ExecCall>
} {
  const calls: Array<ExecCall> = []
  const process: SandboxProcess = {
    exec: (command, options): Promise<ExecResult> => {
      calls.push({ command, options })
      return Promise.resolve({ stdout, stderr: '', exitCode: 0 })
    },
    spawn: () => Promise.reject(new Error('unused')),
  }
  return { process, calls }
}

describe('createExecBackedGit security', () => {
  it('rejects a non-positive-integer depth before it reaches the shell', async () => {
    const { process, calls } = recordingProcess()
    const git = createExecBackedGit(process, '/workspace')
    await expect(
      // An untyped caller could smuggle shell metacharacters via `depth`.
      git.clone({
        url: 'https://github.com/me/app',
        depth: '1; rm -rf /' as never,
      }),
    ).rejects.toThrow(/depth must be a positive integer/)
    await expect(
      git.clone({ url: 'https://github.com/me/app', depth: 0 }),
    ).rejects.toThrow(/depth must be a positive integer/)
    expect(calls).toHaveLength(0)
  })

  it('keeps the auth token out of argv (env-only credential helper)', async () => {
    const { process, calls } = recordingProcess()
    const git = createExecBackedGit(process, '/workspace')
    await git.clone({
      url: 'https://github.com/org/repo.git',
      auth: { username: 'x-access-token', token: 'super-secret-token' },
    })
    const { command, options } = calls[0]!
    // Token must NOT appear in the command line (would leak via ps/logs).
    expect(command).not.toContain('super-secret-token')
    // It must be supplied via the child env instead.
    expect(options?.env?.GIT_ASKPASS_TOKEN).toBe('super-secret-token')
    // The helper references the env var, not the literal token.
    expect(command).toContain('credential.helper')
    expect(command).toContain('${GIT_ASKPASS_TOKEN}')
  })

  it('inserts a -- end-of-options separator before positionals', async () => {
    const { process, calls } = recordingProcess()
    const git = createExecBackedGit(process, '/workspace')
    await git.clone({ url: 'https://example.com/r.git', dir: '/workspace' })
    expect(calls[0]!.command).toContain(' -- ')
    await git.add(['a.ts', 'b.ts'])
    expect(calls[1]!.command).toContain('add -- ')
  })

  it('rejects flag-smuggling values (leading dash)', async () => {
    const { process } = recordingProcess()
    const git = createExecBackedGit(process, '/workspace')
    await expect(
      git.clone({ url: '--upload-pack=touch /tmp/pwned' }),
    ).rejects.toThrow(/argument-injection guard/)
    await expect(git.add(['--output=/etc/x'])).rejects.toThrow(
      /argument-injection guard/,
    )
    await expect(git.status('-C/evil')).rejects.toThrow(
      /argument-injection guard/,
    )
  })

  it('escapes embedded single quotes in values', async () => {
    const { process, calls } = recordingProcess()
    const git = createExecBackedGit(process, '/workspace')
    await git.commit("it's done")
    // The command runs without throwing and the message is single-quote escaped.
    expect(calls[0]!.command).toContain(`commit -m 'it'\\''s done'`)
  })
})

it('defaults to a shallow single-branch clone', async () => {
  const { process, calls } = recordingProcess()
  const git = createExecBackedGit(process, '/workspace')
  await git.clone({ url: 'https://github.com/me/app' })
  const first = calls[0]
  expect(first).toBeDefined()
  if (first !== undefined) {
    expect(first.command).toContain('--depth 1')
    expect(first.command).toContain('--single-branch')
  }
})

it('omits depth for depth: "full" and uses N for a number', async () => {
  const { process, calls } = recordingProcess()
  const git = createExecBackedGit(process, '/workspace')
  await git.clone({ url: 'https://github.com/me/app', depth: 'full' })
  await git.clone({ url: 'https://github.com/me/app', depth: 50 })
  const full = calls[0]
  const numeric = calls[1]
  expect(full).toBeDefined()
  expect(numeric).toBeDefined()
  if (full !== undefined) {
    expect(full.command).not.toContain('--depth')
  }
  if (numeric !== undefined) {
    expect(numeric.command).toContain('--depth 50')
  }
})

// git clone fails when the parent of `dir` does not exist. gitSkill clones
// into `<root>/.tanstack-skills/<name>`, so the parent must be created first.
// Issue #1081 item 2.
it('creates the clone parent directory before git clone', async () => {
  const { process, calls } = recordingProcess()
  const git = createExecBackedGit(process, '/workspace')
  await git.clone({
    url: 'https://github.com/owner/skills-pack',
    dir: '/workspace/.tanstack-skills/skills-pack',
  })
  expect(calls[0]?.command).toBe("mkdir -p '/workspace/.tanstack-skills'")
  expect(calls[1]?.command).toContain('git clone')
  expect(calls[1]?.command).toContain(
    "'/workspace/.tanstack-skills/skills-pack'",
  )
})

describe('createExecBackedGit signal', () => {
  it('passes the signal to every git command of clone, push, and pull', async () => {
    const { process, calls } = recordingProcess()
    const git = createExecBackedGit(process, '/workspace')
    const signal = new AbortController().signal
    await git.clone({ url: 'https://x/r.git', dir: '/workspace/r', signal })
    await git.clone({
      url: 'https://x/r.git',
      dir: '/workspace/s',
      auth: { token: 't' },
      signal,
    })
    await git.push('/workspace/r', { signal })
    await git.pull('/workspace/r', { signal })
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) expect(call.options?.signal).toBe(signal)
  })

  it('sends no options to push and pull without a signal', async () => {
    const { process, calls } = recordingProcess()
    const git = createExecBackedGit(process, '/workspace')
    await git.push()
    await git.pull()
    expect(calls.map((c) => c.options)).toEqual([undefined, undefined])
  })
})

it('rejects nonzero exit codes from Git mutations', async () => {
  const git = createExecBackedGit(
    {
      ...recordingProcess().process,
      exec: async () => ({ exitCode: 128, stdout: '', stderr: 'fatal' }),
    },
    '/workspace',
  )
  await expect(git.clone({ url: 'https://example.com/repo' })).rejects.toThrow(
    'git clone failed with exit code 128',
  )
  await expect(git.add(['file'])).rejects.toThrow(
    'git add failed with exit code 128',
  )
  await expect(git.commit('message')).rejects.toThrow(
    'git commit failed with exit code 128',
  )
  await expect(git.push()).rejects.toThrow('git push failed with exit code 128')
  await expect(git.pull()).rejects.toThrow('git pull failed with exit code 128')
})
