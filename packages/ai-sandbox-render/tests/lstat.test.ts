/**
 * `fs.lstat` parsing against canned exec output. The GNU `stat` probe itself
 * runs in the live suite (BSD `stat` differs, so a local bash cannot run it).
 */
import { describe, expect, it } from 'vitest'
import { RenderHandle } from '../src/handle'
import { fakeClient } from './fakes'

type ExecResult = { exitCode: number; stdout: string; stderr: string }

/** A handle whose exec returns `result` instead of running a command. */
function handleReturning(
  result: (command: string) => ExecResult,
): RenderHandle {
  const handle = new RenderHandle({
    client: fakeClient().sdk,
    id: 'sbx-test',
    workdir: '/workspace',
    snapshotKind: 'filesystem',
  })
  Object.defineProperty(handle, 'exec', {
    value: (command: string) => Promise.resolve(result(command)),
  })
  return handle
}

const ok = (stdout: string): ExecResult => ({ exitCode: 0, stdout, stderr: '' })

describe('RenderHandle.fs.lstat', () => {
  it.each([
    ['81A4:12\n', { type: 'file', mode: 0x81a4, size: 12 }],
    ['81a4:0\n', { type: 'file', mode: 0x81a4, size: 0 }],
    ['41ed:4096\n', { type: 'dir', mode: 0x41ed }],
    ['a1ff:4\n', { type: 'symlink', mode: 0xa1ff }],
    ['c1b6:0\n', { type: 'other', mode: 0xc1b6 }],
  ])('parses %j', async (stdout, expected) => {
    const handle = handleReturning(() => ok(stdout))
    await expect(handle.fs.lstat!('/workspace/x')).resolves.toEqual(expected)
  })

  it.each([
    ['not-a-number', '81a4'],
    ['-1', '81a4'],
    ['', '81a4'],
    ['5', '81a4junk'],
    ['5', ''],
    ['5', '0x81a4'],
    ['9007199254740992', '81a4'],
  ])('rejects malformed lstat fields: size=%s mode=%s', async (size, mode) => {
    const handle = handleReturning(() => ok(`${mode}:${size}\n`))
    await expect(handle.fs.lstat!('/workspace/file')).rejects.toThrow(
      'invalid lstat output',
    )
  })

  it.each(['__TANSTACK_LSTAT_MISSING__', '__TANSTACK_LSTAT_MISSING__\n'])(
    'returns undefined for a verified missing path: %j',
    async (stdout) => {
      const handle = handleReturning(() => ok(stdout))
      await expect(
        handle.fs.lstat!('/workspace/missing'),
      ).resolves.toBeUndefined()
    },
  )

  it('preserves an unverified parent failure', async () => {
    const handle = handleReturning(() => ({
      exitCode: 1,
      stdout: '',
      stderr: 'permission denied',
    }))
    await expect(handle.fs.lstat!('/workspace/file/child')).rejects.toThrow(
      'lstat failed: permission denied',
    )
  })
})

describe('RenderHandle.fs.exists', () => {
  it('rejects when the command fails, instead of reading it as missing', async () => {
    const handle = handleReturning(() => ({
      exitCode: 1,
      stdout: '',
      stderr: 'mkdir: cannot create directory',
    }))
    await expect(handle.fs.exists('/workspace/file')).rejects.toThrow(
      'exists /workspace/file failed (exit 1)',
    )
  })
})
