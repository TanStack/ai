import { Machine, SmolError } from 'smolmachines'
import { afterEach, expect, it, vi } from 'vitest'
import { smolMachinesSandbox } from '../src'

afterEach(() => vi.restoreAllMocks())

it('keeps local creation explicit and replaces an allowlist when policy denies egress', async () => {
  const error = new Error('stop at SDK boundary')
  const create = vi.spyOn(Machine, 'create').mockRejectedValue(error)
  const provider = smolMachinesSandbox({
    resources: { allowHosts: ['example.com'] },
  })
  await expect(
    provider.create({ policy: { capabilities: { network: 'deny' } } }),
  ).rejects.toBe(error)
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      persistent: true,
      branchable: true,
      resources: { network: false },
    }),
    expect.objectContaining({ target: 'local' }),
  )
})

it('does not broaden an empty cloud allowlist or advertise process termination', async () => {
  const error = new Error('stop at SDK boundary')
  const create = vi.spyOn(Machine, 'create').mockRejectedValue(error)
  const provider = smolMachinesSandbox({
    target: 'cloud',
    resources: { network: true, allowHosts: [] },
  })
  await expect(provider.create({})).rejects.toBe(error)
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ resources: { network: false } }),
    expect.objectContaining({ target: 'cloud' }),
  )
  expect(provider.capabilities()).toMatchObject({
    backgroundProcesses: true,
    writableStdin: false,
    killableProcesses: false,
  })
})

it('treats missing machines as gone and surfaces connection failures', async () => {
  const notFound = new SmolError('NOT_FOUND', 'missing')
  const forbidden = new SmolError('FORBIDDEN', 'denied')
  vi.spyOn(Machine, 'open')
    .mockRejectedValueOnce(notFound)
    .mockRejectedValueOnce(forbidden)
  vi.spyOn(Machine, 'delete').mockRejectedValue(notFound)
  const provider = smolMachinesSandbox({ target: 'cloud' })
  await expect(provider.resume({ id: 'mach-gone' })).resolves.toBeNull()
  await expect(provider.resume({ id: 'mach-denied' })).rejects.toBe(forbidden)
  await expect(provider.destroy({ id: 'mach-gone' })).resolves.toBeUndefined()
})
