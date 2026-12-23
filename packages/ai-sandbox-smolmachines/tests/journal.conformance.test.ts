import { runJournalConformance } from '@tanstack/ai-sandbox/testkit'
import { Machine } from 'smolmachines'
import { smolMachinesSandbox } from '../src'

const availability = Machine.localAvailability()
const provider = smolMachinesSandbox({ target: 'local' })

runJournalConformance({
  name: 'smolmachines (local)',
  createHandle: async () => {
    const handle = await provider.create({})
    return { handle, dispose: () => handle.destroy() }
  },
  ...(availability.available
    ? {}
    : { unsupported: { reason: availability.reason } }),
})
