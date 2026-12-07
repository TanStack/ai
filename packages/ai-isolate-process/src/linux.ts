/**
 * Linux only: run every executor under its own uid.
 *
 * Processes with the same uid can read each other's memory and environment through /proc, and signal and trace each
 * other. A child that shares the host's uid can therefore read the host's secrets even with an empty environment.
 * With a uid of its own, an executor can reach none of that, and none of the executors that run at the same time.
 *
 * What each executor gets: no capabilities, `no_new_privs`, no supplementary groups, a `nice` level, an OOM score
 * above the host's, and a limit on processes. After it exits, everything its uid owns is killed and its files in the
 * shared temp directories are deleted. Only then can the uid be handed out again.
 */
import { spawn } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'

export interface LinuxIsolation {
  /**
   * First uid of the range the executors run as. Each executor gets its own uid from `[uidBase, uidBase + uidCount)`.
   * The range must be mapped in the container's user namespace. Nothing else may own processes or files in it,
   * because the host kills everything a uid owns after each execution. Use a different range for each host process.
   */
  uidBase: number
  /** Size of the range (default: 50000). A uid is not handed out again until everything it owned is gone. */
  uidCount?: number
}

const DEFAULT_UID_COUNT = 50_000
const MAX_UID = 0xffff_fffe
const NICE = 10
const OOM_SCORE_ADJ = 1000
const MAX_PROCESSES = 128

// Linux capability numbers, see capabilities(7).
const CAPABILITIES: Record<string, bigint> = {
  CAP_KILL: 5n,
  CAP_SETGID: 6n,
  CAP_SETUID: 7n,
}

/** What `checkLinuxIsolation` needs to know about the host process. */
export interface HostIdentity {
  platform: string
  /** The real and effective uid of the host process. */
  uids: Array<number>
  /** The effective capability set, from the `CapEff` line of /proc/self/status. */
  capEff: bigint | undefined
  /** The `hidepid` option of the /proc mount, when it hides processes of other users. */
  procHidePid?: string
}

/** The `hidepid` value of the /proc mount in `mountinfo`, unless it is off. */
export function procHidePid(mountinfo: string): string | undefined {
  for (const line of mountinfo.split('\n')) {
    const [mount, fs] = line.split(' - ')
    if (mount?.split(' ')[4] !== '/proc' || !fs?.startsWith('proc ')) continue
    const value = /(?:^|,)hidepid=([^,\s]+)/.exec(fs.split(' ')[2] ?? '')?.[1]
    return value === undefined || value === '0' || value === 'off'
      ? undefined
      : value
  }
  return undefined
}

export function currentIdentity(): HostIdentity {
  let capEff: bigint | undefined
  let hidePid: string | undefined
  try {
    const line = /^CapEff:\s+([0-9a-f]+)$/m.exec(
      readFileSync('/proc/self/status', 'utf8'),
    )
    if (line?.[1]) capEff = BigInt(`0x${line[1]}`)
    hidePid = procHidePid(readFileSync('/proc/self/mountinfo', 'utf8'))
  } catch {
    // not Linux, or /proc is not mounted
  }
  return {
    procHidePid: hidePid,
    platform: process.platform,
    uids:
      typeof process.getuid === 'function' &&
      typeof process.geteuid === 'function'
        ? [process.getuid(), process.geteuid()]
        : [],
    capEff,
  }
}

/** Throws unless the host process can run executors under the uids in `linux`. Returns the validated range. */
export function checkLinuxIsolation(
  linux: LinuxIsolation,
  host: HostIdentity = currentIdentity(),
): { uidBase: number; uidCount: number } {
  if (host.platform !== 'linux')
    throw new Error('The `linux` option needs Linux.')
  const { uidBase } = linux
  const uidCount = linux.uidCount ?? DEFAULT_UID_COUNT
  if (!Number.isSafeInteger(uidBase) || uidBase < 1) {
    throw new Error('linux.uidBase must be an integer of 1 or more.')
  }
  if (!Number.isSafeInteger(uidCount) || uidCount < 1) {
    throw new Error('linux.uidCount must be a positive integer.')
  }
  if (uidBase + uidCount - 1 > MAX_UID) {
    throw new Error(`The executor uids must not go above ${MAX_UID}.`)
  }
  // The host kills everything a uid owns after each run. The range must never include the host's own uid.
  const own = host.uids.find(
    (uid) => uid >= uidBase && uid < uidBase + uidCount,
  )
  if (own !== undefined) {
    throw new Error(
      `linux.uidBase and linux.uidCount include the host's own uid (${own}). Pick a range of uids nobody uses.`,
    )
  }
  // The cleanup must see every process of a uid before it hands the uid out again.
  if (host.procHidePid !== undefined) {
    throw new Error(
      `The \`linux\` option needs a /proc that shows every process. /proc is mounted with hidepid=${host.procHidePid}.`,
    )
  }
  const { capEff } = host
  if (capEff !== undefined) {
    const missing = Object.entries(CAPABILITIES)
      .filter(([, bit]) => (capEff & (1n << bit)) === 0n)
      .map(([name]) => name)
    if (missing.length > 0) {
      throw new Error(
        `The \`linux\` option needs ${Object.keys(CAPABILITIES).join(', ')} in the host process. Missing: ${missing.join(', ')}.`,
      )
    }
  }
  return { uidBase, uidCount }
}

/** The uid ranges of the drivers in this process that are not closed. */
const claimedRanges = new Set<{ base: number; count: number }>()

/**
 * Claims `[base, base + count)` for one driver. Throws when another open driver in this process uses a uid of the
 * range. Returns the function that frees the range again.
 */
export function claimUidRange(base: number, count: number): () => void {
  for (const other of claimedRanges) {
    if (base < other.base + other.count && other.base < base + count) {
      throw new Error(
        `The uid range ${base}-${base + count - 1} overlaps the range ${other.base}-${other.base + other.count - 1} of another driver. Give each driver its own range.`,
      )
    }
  }
  const range = { base, count }
  claimedRanges.add(range)
  return () => void claimedRanges.delete(range)
}

/** Hands out one uid per executor, in rotation, so a uid comes back as late as possible. */
export class UidPool {
  private readonly busy = new Set<number>()
  private readonly lost = new Set<number>()
  private cursor = 0

  constructor(
    private readonly base: number,
    private readonly count: number,
  ) {}

  take(): number {
    for (let tries = 0; tries < this.count; tries++) {
      const uid = this.base + (this.cursor++ % this.count)
      if (!this.busy.has(uid) && !this.lost.has(uid)) {
        this.busy.add(uid)
        return uid
      }
    }
    throw new Error('No executor uid is free.')
  }

  /** Everything the uid owned is gone: it can be handed out again. */
  release(uid: number): void {
    this.busy.delete(uid)
  }

  /** Something the uid owned survived the reaper: never hand it out again. */
  retire(uid: number): void {
    this.busy.delete(uid)
    this.lost.add(uid)
  }
}

/** A command and its arguments. */
export type Argv = [command: string, ...args: Array<string>]

/** The command line that starts `node` under `uid` with the limits above. Util-linux and coreutils must be installed. */
export function launchArgv(uid: number, node: Argv): Argv {
  return [
    'choom',
    '-n',
    String(OOM_SCORE_ADJ),
    '--',
    'nice',
    '-n',
    String(NICE),
    'prlimit',
    `--nproc=${MAX_PROCESSES}`,
    '--core=0',
    '--',
    'setpriv',
    ...dropToUid(uid),
    ...node,
  ]
}

/** The `setpriv` arguments that make a process run as `uid`, with no group, no capability and no way to get one. */
function dropToUid(uid: number): Array<string> {
  return [
    `--reuid=${uid}`,
    `--regid=${uid}`,
    '--clear-groups',
    '--inh-caps=-all',
    '--ambient-caps=-all',
    '--no-new-privs',
    '--',
  ]
}

// Runs as the executor's uid: kill everything it owns (twice, in case something forked in between), then delete its
// files. It first gives the uid access to its own directories again, so a directory set to mode 000 cannot keep its
// files. It also goes into other file systems mounted below the temp directories. It fails when a file is left.
const REAP_SCRIPT = `[ "$(id -u)" = "$0" ] || exit 99
kill -9 -1
sleep 0.05
kill -9 -1
find /tmp /var/tmp /dev/shm -user "$0" -type d -exec chmod u+rwx {} \\; 2>/dev/null
find /tmp /var/tmp /dev/shm -user "$0" -delete 2>/dev/null
[ -z "$(find /tmp /var/tmp /dev/shm -user "$0" -print -quit 2>/dev/null)" ] || exit 98
exit 0`

/**
 * The number of live (not zombie) processes whose real or effective uid is `uid`. Throws when it cannot read the
 * whole list, so an unreadable process never counts as gone.
 */
export function countProcesses(uid: number): number {
  let count = 0
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const status = readFileSync(`/proc/${name}/status`, 'utf8')
      const owner = /^Uid:\s+(\d+)\s+(\d+)/m.exec(status)
      const state = /^State:\s+(\S)/m.exec(status)
      if (
        owner &&
        state?.[1] !== 'Z' &&
        (Number(owner[1]) === uid || Number(owner[2]) === uid)
      ) {
        count++
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // ENOENT and ESRCH: the process exited while we looked. Anything else: we cannot tell, so do not count it as gone.
      if (code !== 'ENOENT' && code !== 'ESRCH') throw error
    }
  }
  return count
}

/**
 * Kill everything `uid` owns and delete its files. Resolves to whether the cleanup ran and nothing the uid owned is
 * left. The driver never hands out a uid again when this is false.
 */
export async function reapUid(uid: number): Promise<boolean> {
  const exitCode = await new Promise<number | null>((resolve) => {
    const reaper = spawn(
      'setpriv',
      [...dropToUid(uid), '/bin/sh', '-c', REAP_SCRIPT, String(uid)],
      { env: {}, cwd: '/', stdio: 'ignore' },
    )
    reaper.once('error', () => resolve(null))
    reaper.once('exit', (code) => resolve(code))
  })
  return exitCode === 0 && countProcesses(uid) === 0
}
