/**
 * Runs the real `railway` SDK against a fake GraphQL `fetch`. A project token
 * in `RAILWAY_TOKEN` must be enough: the SDK looks up the token's environment
 * (railway 3.17+), so `RAILWAY_ENVIRONMENT_ID` is not needed.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { railwaySandbox } from '../src/index'

afterEach(() => {
  vi.unstubAllEnvs()
})

it('takes the environment from a project token in RAILWAY_TOKEN', async () => {
  vi.stubEnv('RAILWAY_TOKEN', 'project-token')
  vi.stubEnv('RAILWAY_API_TOKEN', '')
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', '')
  const environmentIds: Array<string> = []
  const fetch = async (_url: unknown, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body))
    if (variables?.environmentId) environmentIds.push(variables.environmentId)
    const data = query.includes('RailwayProjectToken')
      ? { projectToken: { projectId: 'project-1', environmentId: 'env-1' } }
      : { sandboxCheckpoints: [] }
    return Response.json({ data })
  }

  await railwaySandbox({ fetch }).deleteSnapshot?.({ snapshotId: 'tsai-x' })

  expect(environmentIds).toEqual(['env-1'])
})
