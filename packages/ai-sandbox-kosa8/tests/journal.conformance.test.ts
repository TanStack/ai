/**
 * Journal conformance for the kosa8 provider.
 *
 * NO `followUnsupported`: `killableProcesses` is `true`, so the follow cases
 * RUN with a key and name-skip without one. Flipping the capability to `false`
 * fails the always-running first case until this file declares it, so the
 * declaration cannot drift from the provider.
 */
import { runJournalConformance } from '@tanstack/ai-sandbox/testkit'
import { kosa8Sandbox } from '../src/index'

// Auto-gate: these cases create real sandboxes, which the key's plan is billed
// for.
const apiKey = process.env.KOSA8_API_KEY

runJournalConformance({
  name: 'kosa8',
  createHandle: async () => {
    const provider = kosa8Sandbox(apiKey !== undefined ? { apiKey } : {})
    const handle = await provider.create({})
    return { handle, dispose: () => handle.destroy() }
  },
  ...(apiKey
    ? {}
    : { unsupported: { reason: 'no KOSA8_API_KEY in the environment' } }),
})
