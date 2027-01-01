import { test, expect } from './fixtures'

test('a timed out video poll cancels the download without cancelling the job', async ({
  request,
}) => {
  const response = await request.get('/api/video-body-abort', { timeout: 5000 })
  expect(await response.json()).toEqual({
    errorName: 'TimeoutError',
    bodyCancelled: true,
    jobCancelled: false,
  })
})
