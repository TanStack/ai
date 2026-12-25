import { test, expect } from './fixtures'

/**
 * Two clients on one thread run the same pending client tool and submit at the
 * same time. The server rejects one with `conflict`. That client must take the
 * winner's outcome and send again, and must not run the tool a second time.
 */
test('a client that loses a resume conflict can send again', async ({
  request,
}) => {
  const response = await request.post('/api/multi-client-tool')
  expect(response.ok()).toBe(true)
  expect(await response.json()).toEqual({
    ok: true,
    rejected: 1,
    toolRuns: 2,
    texts: ['Look up the account', 'answer 1', 'Continue', 'answer 2'],
  })
})
