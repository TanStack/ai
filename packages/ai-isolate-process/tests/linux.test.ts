import { describe, expect, it } from 'vitest'
import {
  UidPool,
  checkLinuxIsolation,
  claimUidRange,
  countProcesses,
  launchArgv,
  procHidePid,
} from '../src/linux'
import type { Argv, HostIdentity } from '../src/linux'

// The checks that need no privileges. tests/linux.live.test.ts runs the real thing.

const KILL = 1n << 5n
const SETGID = 1n << 6n
const SETUID = 1n << 7n

const host = (changes: Partial<HostIdentity> = {}): HostIdentity => ({
  platform: 'linux',
  uids: [1000, 1000],
  capEff: KILL | SETGID | SETUID,
  ...changes,
})

describe('UidPool', () => {
  it('gives every executor that runs at the same time its own uid', () => {
    const pool = new UidPool(5000, 100)
    const taken = Array.from({ length: 100 }, () => pool.take())
    expect(new Set(taken).size).toBe(100)
    expect(Math.min(...taken)).toBe(5000)
    expect(Math.max(...taken)).toBe(5099)
  })

  it('refuses to hand out a uid twice, and says when none is left', () => {
    const pool = new UidPool(5000, 3)
    pool.take()
    pool.take()
    pool.take()
    expect(() => pool.take()).toThrow(/No executor uid is free/)
  })

  it('hands a released uid out again, but not at once', () => {
    const pool = new UidPool(5000, 3)
    const first = pool.take()
    pool.release(first)
    // The next ones come first, so a uid is reused as late as possible.
    expect([pool.take(), pool.take()]).toEqual([5001, 5002])
    expect(pool.take()).toBe(first)
  })

  it('never hands out a uid that was retired', () => {
    const pool = new UidPool(5000, 2)
    const first = pool.take()
    pool.retire(first)
    const second = pool.take()
    pool.release(second)
    for (let i = 0; i < 10; i++) {
      const uid = pool.take()
      expect(uid).not.toBe(first)
      pool.release(uid)
    }
  })
})

describe('checkLinuxIsolation', () => {
  it('accepts a range and fills in the default size', () => {
    expect(checkLinuxIsolation({ uidBase: 200000 }, host())).toEqual({
      uidBase: 200000,
      uidCount: 50000,
    })
    expect(checkLinuxIsolation({ uidBase: 10, uidCount: 5 }, host())).toEqual({
      uidBase: 10,
      uidCount: 5,
    })
  })

  it('needs Linux', () => {
    expect(() =>
      checkLinuxIsolation({ uidBase: 200000 }, host({ platform: 'darwin' })),
    ).toThrow(/needs Linux/)
  })

  it.each([
    ['root', { uidBase: 0 }],
    ['a negative uid', { uidBase: -5 }],
    ['a fractional uid', { uidBase: 1000.5 }],
    ['a size of zero', { uidBase: 200000, uidCount: 0 }],
    [
      'a range past the largest uid',
      { uidBase: 4_294_967_000, uidCount: 1000 },
    ],
  ])('rejects %s', (_name, linux) => {
    expect(() => checkLinuxIsolation(linux, host())).toThrow()
  })

  // The host kills everything a uid owns after each run. A range that holds the host's own uid would kill the host.
  it.each([
    ['the real uid', host({ uids: [1000, 0] })],
    ['the effective uid', host({ uids: [0, 1000] })],
  ])('rejects a range that holds %s of the host', (_name, identity) => {
    expect(() =>
      checkLinuxIsolation({ uidBase: 900, uidCount: 200 }, identity),
    ).toThrow(/host's own uid \(1000\)/)
    expect(() =>
      checkLinuxIsolation({ uidBase: 1001, uidCount: 200 }, identity),
    ).not.toThrow()
  })

  it('names the capabilities the host lacks', () => {
    expect(() =>
      checkLinuxIsolation({ uidBase: 200000 }, host({ capEff: SETUID })),
    ).toThrow(/Missing: CAP_KILL, CAP_SETGID/)
    expect(() =>
      checkLinuxIsolation({ uidBase: 200000 }, host({ capEff: 0n })),
    ).toThrow(/Missing: CAP_KILL, CAP_SETGID, CAP_SETUID/)
  })

  it('does not block a host whose capabilities cannot be read', () => {
    expect(() =>
      checkLinuxIsolation({ uidBase: 200000 }, host({ capEff: undefined })),
    ).not.toThrow()
  })
})

describe('launchArgv', () => {
  const node: Argv = ['/usr/bin/node', '--permission', 'executor.js']

  it('starts node as the uid, after the limits, with every privilege dropped', () => {
    const argv = launchArgv(200007, node)
    expect(argv.slice(0, 11)).toEqual([
      'choom',
      '-n',
      '1000',
      '--',
      'nice',
      '-n',
      '10',
      'prlimit',
      '--nproc=128',
      '--core=0',
      '--',
    ])
    expect(argv.slice(11)).toEqual([
      'setpriv',
      '--reuid=200007',
      '--regid=200007',
      '--clear-groups',
      '--inh-caps=-all',
      '--ambient-caps=-all',
      '--no-new-privs',
      '--',
      ...node,
    ])
  })

  it('sets the limits first, then drops the uid, then starts node', () => {
    const argv = launchArgv(200007, node)
    expect(argv.indexOf('prlimit')).toBeLessThan(argv.indexOf('setpriv'))
    expect(argv.indexOf('choom')).toBeLessThan(argv.indexOf('setpriv'))
  })
})

describe.skipIf(process.platform !== 'linux')('countProcesses', () => {
  it('counts the processes of a uid', () => {
    expect(countProcesses(process.getuid!())).toBeGreaterThanOrEqual(1)
    expect(countProcesses(4_294_000_000)).toBe(0)
  })
})

describe('claimUidRange', () => {
  it('refuses a range that overlaps the range of an open driver', () => {
    const release = claimUidRange(300_000, 100)
    try {
      expect(() => claimUidRange(300_050, 100)).toThrow(/overlaps/)
      expect(() => claimUidRange(299_950, 51)).toThrow(/overlaps/)
      // Next to it is fine.
      claimUidRange(300_100, 10)()
      claimUidRange(299_990, 10)()
    } finally {
      release()
    }
  })

  it('frees the range again', () => {
    claimUidRange(310_000, 10)()
    claimUidRange(310_000, 10)()
  })
})

describe('procHidePid', () => {
  const line = (options: string): string =>
    `22 1 0:21 / /proc rw,nosuid,nodev,noexec,relatime shared:12 - proc proc ${options}`

  it('finds a hidepid option that hides processes', () => {
    expect(procHidePid(line('rw,hidepid=invisible'))).toBe('invisible')
    expect(procHidePid(line('rw,hidepid=2,gid=10'))).toBe('2')
  })

  it('ignores hidepid=0, a missing option, and other mounts', () => {
    expect(procHidePid(line('rw'))).toBeUndefined()
    expect(procHidePid(line('rw,hidepid=0'))).toBeUndefined()
    expect(procHidePid(line('rw,hidepid=off'))).toBeUndefined()
    expect(
      procHidePid(
        '30 22 0:5 / /proc/sys ro shared:13 - proc proc rw,hidepid=2',
      ),
    ).toBeUndefined()
  })

  it('makes checkLinuxIsolation refuse the host', () => {
    expect(() =>
      checkLinuxIsolation({ uidBase: 200000 }, host({ procHidePid: '2' })),
    ).toThrow(/hidepid=2/)
  })
})
