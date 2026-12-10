import { test, expect } from './fixtures'

test.describe('harness: snapshot after a backlog', () => {
  // The log has 20 KB of records and no snapshot. The host saves a snapshot
  // after 10 KB, and one turn writes far less than that. The records that
  // the open reads count toward the limit, so the turn saves a snapshot.
  test('saves a snapshot at the first write after a backlog over the byte limit', async ({
    request,
    testId,
  }) => {
    const response = await request.post(
      `/api/harness-snapshot-backlog?testId=${encodeURIComponent(testId)}`,
    )
    expect(response.ok()).toBe(true)
    const result: {
      error?: string
      text?: string
      backlogSeq?: number
      snapshotSeq?: number | null
    } = await response.json()
    expect(result.error ?? null).toBeNull()
    expect(result.text).toBe('Hello after the backlog.')
    expect(result.snapshotSeq).toBeGreaterThan(result.backlogSeq ?? 0)
  })
})
