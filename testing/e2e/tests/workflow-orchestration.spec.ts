import { expect, test } from '@playwright/test'

/**
 * Provider-free Workflow integration harness. The route uses a fixed agent
 * stream, so no model HTTP request reaches aimock.
 */
test('Workflow-backed orchestration streams a draft and replays it across approval and publication', async ({
  request,
}) => {
  const response = await request.post('/api/workflow-orchestration', {
    data: { action: 'start' },
  })
  expect(response.ok()).toBeTruthy()

  const chunks = parseSse(await response.text())
  const types = chunks.map((chunk) => chunk.type)

  expect(types).toEqual([
    'RUN_STARTED',
    'STEP_STARTED',
    'SUBAGENT_STARTED',
    'TEXT_MESSAGE_START',
    'TEXT_MESSAGE_CONTENT',
    'TEXT_MESSAGE_END',
    'SUBAGENT_FINISHED',
    'STEP_FINISHED',
    'CUSTOM',
  ])
  expect(chunks[1]).toMatchObject({
    stepName: 'writer',
    metadata: {
      tanstack: { stepId: 'draft', stepType: 'agent' },
    },
  })
  const delta = chunks.find((chunk) => chunk.type === 'TEXT_MESSAGE_CONTENT')
  expect(delta).toMatchObject({
    delta: 'Workflow-backed response',
    metadata: {
      tanstack: { stepId: 'draft', attempt: 1, attemptId: expect.any(String) },
    },
  })
  expect(chunks.some((chunk) => chunk.runId === 'inner-model-run')).toBe(false)
  expect(chunks.at(-1)).toMatchObject({ name: 'workflow.approval.requested' })

  const runId = chunks[0]?.runId
  const approval = chunks.at(-1)?.value
  if (
    typeof approval !== 'object' ||
    approval === null ||
    !('approvalId' in approval)
  ) {
    throw new Error('Workflow did not request approval')
  }
  const accepted = await request.post('/api/workflow-orchestration', {
    data: { action: 'approve', runId, approvalId: approval.approvalId },
  })
  expect(accepted.ok()).toBeTruthy()
  const approvalChunks = parseSse(await accepted.text())
  expect(approvalChunks.at(-1)).toMatchObject({
    name: 'workflow.signal.awaited',
    value: { name: 'catalog.published' },
  })

  const published = await request.post('/api/workflow-orchestration', {
    data: { action: 'published', runId },
  })
  expect(published.ok()).toBeTruthy()
  const publishedChunks = parseSse(await published.text())
  expect(publishedChunks.at(-1)).toMatchObject({
    type: 'RUN_FINISHED',
    result: { draft: 'Workflow-backed response', published: true },
  })
  expect(
    [...approvalChunks, ...publishedChunks].some(
      (chunk) => chunk.type === 'SUBAGENT_STARTED',
    ),
  ).toBe(false)
})

function parseSse(body: string): Array<Record<string, unknown>> {
  return body
    .split('\n\n')
    .filter((block) => block.trim().length > 0)
    .map((block) => {
      const data = block.split('\n').find((line) => line.startsWith('data:'))
      if (!data) throw new Error('SSE event missing data')
      return JSON.parse(data.slice(data.indexOf(':') + 1).trim())
    })
}
