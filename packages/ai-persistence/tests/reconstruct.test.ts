import { describe, expect, it } from 'vitest'
import type { ModelMessage } from '@tanstack/ai'
import { defineMessageStore, loadChat, memoryPersistence } from '../src'
import type { MessageStore } from '../src'
import { reconstructChat } from '../src/reconstruct'
import { defineAIPersistence } from '../src/types'
import type { ReconstructedChat } from '../src/reconstruct'

async function body(response: Response): Promise<ReconstructedChat> {
  return (await response.json()) as ReconstructedChat
}

function textOf(message: ReconstructedChat['messages'][number]): string {
  const part = message.parts.find((p) => p.type === 'text')
  return part && 'content' in part ? (part.content ?? '') : ''
}

function idsOf(parsed: ReconstructedChat) {
  return parsed.messages.map((message) => message.id)
}

function chatUrl(query = 'threadId=t1') {
  if (query === '') return 'http://example.test/api/chat'
  return `http://example.test/api/chat?${query}`
}

async function hydrate(
  persistence: Parameters<typeof reconstructChat>[0],
  url: string,
) {
  return body(await reconstructChat(persistence, new Request(url)))
}

async function saveThread(messages: Array<ModelMessage>, threadId = 't1') {
  const persistence = memoryPersistence()
  await persistence.stores.messages.saveThread(threadId, messages)
  return persistence
}

const threeTurnThread: Array<ModelMessage> = [
  { id: '1', role: 'user', content: 'one' },
  { id: '2', role: 'assistant', content: 'two' },
  { id: '3', role: 'user', content: 'three' },
]

describe('reconstructChat', () => {
  it('returns the stored transcript (as UI messages) for a known threadId', async () => {
    const persistence = memoryPersistence()
    await persistence.stores.messages!.saveThread('t1', [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ])

    const response = await reconstructChat(persistence, new Request(chatUrl()))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const parsed = await body(response)
    expect(parsed.messages).toHaveLength(2)
    expect(parsed.messages[0]?.role).toBe('user')
    expect(textOf(parsed.messages[0]!)).toBe('hello')
    // No run is generating for the thread.
    expect(parsed.activeRun).toBeNull()
  })

  it('restores persisted structured output as a message part', async () => {
    const persistence = memoryPersistence()
    const structuredOutput = {
      type: 'structured-output' as const,
      status: 'complete' as const,
      raw: '{"name":"Ada"}',
      data: { name: 'Ada' },
      partial: { name: 'Ada' },
    }
    await persistence.stores.messages!.saveThread('t1', [
      {
        id: 'assistant-1',
        role: 'assistant',
        content: structuredOutput.raw,
        structuredOutput,
      },
    ])

    const parsed = await hydrate(persistence, chatUrl())
    expect(parsed.messages[0]).toMatchObject({
      id: 'assistant-1',
      role: 'assistant',
      parts: [structuredOutput],
    })
  })

  it('restores persisted ui-resource widgets into parts', async () => {
    const persistence = memoryPersistence()
    const uiResource = {
      type: 'ui-resource' as const,
      resource: {
        uri: 'ui://widget/todos',
        mimeType: 'text/html',
        text: '<div>todos</div>',
      },
      toolCallId: 'tc-1',
      toolName: 'getTodos',
    }
    await persistence.stores.messages!.saveThread('t1', [
      {
        id: 'assistant-1',
        role: 'assistant',
        content: 'here',
        name: 'Ada',
        metadata: { tanstack: { uiResources: [uiResource] } },
      },
    ])

    const parsed = await hydrate(persistence, chatUrl())

    expect(parsed.messages[0]).toMatchObject({
      id: 'assistant-1',
      role: 'assistant',
      name: 'Ada',
      parts: [{ type: 'text', content: 'here' }, uiResource],
    })
  })

  it('restores persisted message metadata', async () => {
    const persistence = memoryPersistence()
    await persistence.stores.messages!.saveThread('t1', [
      {
        id: 'user-1',
        role: 'user',
        content: 'hello',
        metadata: { author: { id: 'user-42' } },
      },
    ])

    const parsed = await hydrate(persistence, chatUrl())

    expect(parsed.messages[0]).toMatchObject({
      id: 'user-1',
      role: 'user',
      metadata: { author: { id: 'user-42' } },
    })
  })

  it('reports the active run for a thread that is still generating', async () => {
    const persistence = memoryPersistence()
    await persistence.stores.messages!.saveThread('t1', [
      { role: 'user', content: 'write a long story' },
    ])
    await persistence.stores.runs!.createOrResume({
      runId: 'run-live',
      threadId: 't1',
      startedAt: 1000,
    })

    const parsed = await hydrate(persistence, chatUrl())
    expect(parsed.activeRun).toEqual({ runId: 'run-live' })

    // Once the run finishes, no active run is reported.
    await persistence.stores.runs!.update('run-live', { status: 'completed' })
    const after = await hydrate(persistence, chatUrl())
    expect(after.activeRun).toBeNull()
  })

  it('lists finished runs with their timings when includeRuns is set (#1061)', async () => {
    const persistence = memoryPersistence()
    await persistence.stores.messages.saveThread('t1', [
      { id: 'u1', role: 'user', content: 'one' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'two',
        metadata: { tanstack: { run: { id: 'r1' } } },
      },
      { id: 'u2', role: 'user', content: 'three' },
    ])
    const runs = persistence.stores.runs
    await runs.createOrResume({ runId: 'r1', threadId: 't1', startedAt: 1000 })
    await runs.update('r1', { status: 'completed', finishedAt: 4000 })
    await runs.createOrResume({ runId: 'r2', threadId: 't1', startedAt: 5000 })
    await runs.update('r2', { status: 'failed', finishedAt: 6000 })
    await runs.createOrResume({ runId: 'r3', threadId: 't1', startedAt: 7000 })

    const withRuns = await body(
      await reconstructChat(persistence, new Request(chatUrl()), {
        includeRuns: true,
      }),
    )
    const plain = await hydrate(persistence, chatUrl())

    expect(withRuns.runs).toEqual([
      { runId: 'r1', status: 'completed', startedAt: 1000, finishedAt: 4000 },
      { runId: 'r2', status: 'failed', startedAt: 5000, finishedAt: 6000 },
    ])
    expect(withRuns.activeRun).toEqual({ runId: 'r3' })
    // The assistant message of each run carries that run's timings.
    expect(withRuns.messages[1]?.metadata?.tanstack).toEqual({
      run: { id: 'r1', startedAt: 1000, finishedAt: 4000 },
    })
    expect(withRuns.messages[0]?.metadata?.tanstack?.run).toBeUndefined()
    expect('runs' in plain).toBe(false)
    expect(plain.messages[1]?.metadata?.tanstack?.run).toEqual({ id: 'r1' })
  })

  it('returns an empty transcript and no active run when threadId is missing or unknown', async () => {
    const persistence = memoryPersistence()
    const missing = await hydrate(persistence, chatUrl(''))
    expect(missing).toEqual({ messages: [], activeRun: null, interrupts: null })

    const unknown = await hydrate(persistence, chatUrl('threadId=nope'))
    expect(unknown).toEqual({ messages: [], activeRun: null, interrupts: null })
  })

  it('reports pending interrupts so a reload re-prompts the approval', async () => {
    const persistence = memoryPersistence()
    await persistence.stores.messages!.saveThread('t1', [
      { role: 'user', content: 'send an email' },
    ])
    const payload = {
      id: 'int-1',
      type: 'tool-approval',
      toolName: 'sendEmail',
      toolCallId: 'call-1',
    }
    await persistence.stores.interrupts!.create({
      interruptId: 'int-1',
      runId: 'run-paused',
      threadId: 't1',
      requestedAt: 1000,
      payload,
    })

    const parsed = await hydrate(persistence, chatUrl())
    expect(parsed.interrupts).toEqual({
      runId: 'run-paused',
      pending: [payload],
    })
  })

  it('shows a call that waits for an approval as live, and leaves a client call as it is', async () => {
    const persistence = memoryPersistence()
    const call = (id: string, name: string) => ({
      id,
      type: 'function' as const,
      function: { name, arguments: '{}' },
    })
    await persistence.stores.messages.saveThread('t1', [
      { id: 'u1', role: 'user', content: 'send an email' },
      {
        id: 'a1',
        role: 'assistant',
        content: null,
        toolCalls: [call('call-1', 'sendEmail'), call('call-2', 'pickFile')],
      },
    ])
    for (const interruptId of ['approval_call-1', 'client_tool_call-2']) {
      await persistence.stores.interrupts.create({
        interruptId,
        runId: 'run-paused',
        threadId: 't1',
        requestedAt: 1000,
        payload: { id: interruptId, reason: 'tool_call', message: 'Waits' },
      })
    }

    const parsed = await hydrate(persistence, chatUrl())
    const calls = parsed.messages
      .flatMap((message) => message.parts)
      .filter((part) => part.type === 'tool-call')
    expect(calls).toEqual([
      expect.objectContaining({
        id: 'call-1',
        state: 'approval-requested',
        approval: { id: 'approval_call-1', needsApproval: true },
      }),
      expect.objectContaining({ id: 'call-2', state: 'input-complete' }),
    ])
    expect(calls[1]).not.toHaveProperty('approval')
  })

  it('returns 403 when authorize returns false', async () => {
    const persistence = memoryPersistence()
    await persistence.stores.messages!.saveThread('t1', [
      { role: 'user', content: 'secret' },
    ])

    const response = await reconstructChat(
      persistence,
      new Request(chatUrl()),
      { authorize: () => false },
    )
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'Forbidden' })
  })

  it('returns a custom Response from authorize', async () => {
    const persistence = memoryPersistence()
    const response = await reconstructChat(
      persistence,
      new Request(chatUrl()),
      {
        authorize: () =>
          new Response(JSON.stringify({ error: 'login' }), { status: 401 }),
      },
    )
    expect(response.status).toBe(401)
  })

  it('honors a custom query param name', async () => {
    const persistence = memoryPersistence()
    await persistence.stores.messages!.saveThread('custom-id', [
      { role: 'user', content: 'via-param' },
    ])
    const response = await reconstructChat(
      persistence,
      new Request(chatUrl('id=custom-id')),
      { param: 'id' },
    )
    const parsed = await body(response)
    expect(textOf(parsed.messages[0]!)).toBe('via-param')
  })

  it('interleaves stored activity at the saved index', async () => {
    const persistence = memoryPersistence()
    await persistence.stores.messages!.saveThread('t1', [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'ok' },
    ])
    await persistence.stores.activities!.saveActivities('t1', [
      {
        id: 'act-1',
        activityType: 'SEARCH',
        content: { q: 'x' },
        index: 1,
      },
    ])

    const parsed = await body(
      await reconstructChat(
        persistence,
        new Request('http://example.test/api/chat?threadId=t1'),
      ),
    )
    expect(parsed.messages.map((message) => message.role)).toEqual([
      'user',
      'activity',
      'assistant',
    ])
    expect(parsed.messages[1]).toMatchObject({
      id: 'act-1',
      role: 'activity',
      parts: [
        { type: 'activity', activityType: 'SEARCH', content: { q: 'x' } },
      ],
    })
  })

  it('leaves reconstruct unchanged when the activities store is absent', async () => {
    const memory = memoryPersistence()
    await memory.stores.messages!.saveThread('t1', [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'ok' },
    ])
    await memory.stores.activities!.saveActivities('t1', [
      {
        id: 'act-1',
        activityType: 'SEARCH',
        content: { q: 'x' },
        index: 1,
      },
    ])

    const parsed = await body(
      await reconstructChat(
        defineAIPersistence({ stores: { messages: memory.stores.messages! } }),
        new Request('http://example.test/api/chat?threadId=t1'),
      ),
    )
    expect(parsed.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ])
  })
})

describe('reconstructChat paging', () => {
  it('with limit returns the newest UI window and page.truncated', async () => {
    const persistence = await saveThread(threeTurnThread)
    const parsed = await hydrate(persistence, chatUrl('threadId=t1&limit=2'))
    expect(idsOf(parsed)).toEqual(['2', '3'])
    expect(parsed.page).toEqual({ truncated: true, cursor: '2' })
  })

  it('limit=0 returns the full thread', async () => {
    const persistence = await saveThread(threeTurnThread)
    const parsed = await hydrate(persistence, chatUrl('threadId=t1&limit=0'))
    expect(idsOf(parsed)).toEqual(['1', '2', '3'])
    expect(parsed.page).toBeUndefined()
  })

  it('unknown before returns empty messages and keeps truncated true', async () => {
    const persistence = await saveThread(threeTurnThread)
    await persistence.stores.runs.createOrResume({
      runId: 'run-live',
      threadId: 't1',
      startedAt: 1000,
    })
    const parsed = await hydrate(
      persistence,
      chatUrl('threadId=t1&limit=2&before=no-such-cursor'),
    )
    expect(parsed.messages).toEqual([])
    expect(parsed.page).toEqual({
      truncated: true,
      cursor: 'no-such-cursor',
    })
    expect(parsed.activeRun).toEqual({ runId: 'run-live' })
  })

  it('does not split an assistant from its tool result across a page', async () => {
    const persistence = await saveThread([
      { id: 'user-1', role: 'user', content: 'ask' },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'lookup', arguments: '{}' },
          },
        ],
      },
      {
        id: 'tool-1',
        role: 'tool',
        toolCallId: 'call-1',
        content: 'found it',
      },
      { id: 'user-2', role: 'user', content: 'thanks' },
    ])
    const parsed = await hydrate(persistence, chatUrl('threadId=t1&limit=2'))
    expect(idsOf(parsed)).toEqual(['assistant-1', 'user-2'])
    expect(parsed.messages[0]?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'tool-call', id: 'call-1' }),
        expect.objectContaining({
          type: 'tool-result',
          toolCallId: 'call-1',
          content: 'found it',
        }),
      ]),
    )
  })

  describe('with stored activity', () => {
    // Full UI transcript: u1, act-early, a1, u2, a2, u3, act-late, a3.
    async function activityThread() {
      const persistence = await saveThread([
        { id: 'u1', role: 'user', content: 'one' },
        { id: 'a1', role: 'assistant', content: 'one' },
        { id: 'u2', role: 'user', content: 'two' },
        { id: 'a2', role: 'assistant', content: 'two' },
        { id: 'u3', role: 'user', content: 'three' },
        { id: 'a3', role: 'assistant', content: 'three' },
      ])
      await persistence.stores.activities.saveActivities('t1', [
        { id: 'act-early', activityType: 'PLAN', content: {}, index: 1 },
        { id: 'act-late', activityType: 'PLAN', content: {}, index: 6 },
      ])
      return persistence
    }

    it('puts each activity only on the newest page that holds its index', async () => {
      const parsed = await hydrate(
        await activityThread(),
        chatUrl('threadId=t1&limit=3'),
      )
      expect(idsOf(parsed)).toEqual(['u3', 'act-late', 'a3'])
      expect(parsed.page).toEqual({ truncated: true, cursor: 'u3' })
    })

    it('walks older pages without repeating or moving activity', async () => {
      const persistence = await activityThread()
      const middle = await hydrate(
        persistence,
        chatUrl('threadId=t1&limit=3&before=u3'),
      )
      expect(idsOf(middle)).toEqual(['a1', 'u2', 'a2'])
      expect(middle.page).toEqual({ truncated: true, cursor: 'a1' })

      const oldest = await hydrate(
        persistence,
        chatUrl('threadId=t1&limit=3&before=a1'),
      )
      expect(idsOf(oldest)).toEqual(['u1', 'act-early'])
      expect(oldest.page).toEqual({ truncated: false })
    })
  })

  it('loads an older window from the minted cursor without overlapping ids', async () => {
    const persistence = await saveThread(threeTurnThread)
    const older = await hydrate(
      persistence,
      chatUrl('threadId=t1&limit=2&before=2'),
    )
    expect(idsOf(older)).toEqual(['1'])
    expect(older.page).toEqual({ truncated: false })
  })

  it('mints a library cursor when a MessagePage is longer than pageSize', async () => {
    const persistence = memoryPersistence()
    const inner = persistence.stores.messages
    persistence.stores.messages = defineMessageStore({
      loadThread(threadId, options) {
        if (options?.limit === undefined) {
          return inner.loadThread(threadId)
        }
        return Promise.resolve({
          messages: threeTurnThread,
          truncated: true as const,
          cursor: 'before-1',
        })
      },
      saveThread(threadId, messages) {
        return inner.saveThread(threadId, messages)
      },
    } as MessageStore)
    const parsed = await hydrate(persistence, chatUrl('threadId=t1&limit=2'))
    expect(idsOf(parsed)).toEqual(['2', '3'])
    expect(parsed.page).toEqual({ truncated: true, cursor: '2' })
  })

  it('keeps a MessagePage adapter cursor when the UI window fits pageSize', async () => {
    const persistence = memoryPersistence()
    const inner = persistence.stores.messages
    persistence.stores.messages = defineMessageStore({
      loadThread(threadId, options) {
        if (options?.limit === undefined) {
          return inner.loadThread(threadId)
        }
        return Promise.resolve({
          messages: [
            { id: '2', role: 'assistant', content: 'two' },
            { id: '3', role: 'user', content: 'three' },
          ],
          truncated: true as const,
          cursor: 'adapter-cursor',
        })
      },
      saveThread(threadId, messages) {
        return inner.saveThread(threadId, messages)
      },
    } as MessageStore)
    const parsed = await hydrate(persistence, chatUrl('threadId=t1&limit=2'))
    expect(idsOf(parsed)).toEqual(['2', '3'])
    expect(parsed.page).toEqual({
      truncated: true,
      cursor: 'adapter-cursor',
    })
  })

  it('slices an array adapter that honors limit plus one', async () => {
    const persistence = memoryPersistence()
    const inner = persistence.stores.messages
    await inner.saveThread('t1', threeTurnThread)
    persistence.stores.messages = defineMessageStore({
      loadThread(threadId, options) {
        const limit = options?.limit
        if (limit === undefined) {
          return inner.loadThread(threadId)
        }
        return inner
          .loadThread(threadId)
          .then((list) => list.slice(Math.max(0, list.length - limit)))
      },
      saveThread(threadId, messages) {
        return inner.saveThread(threadId, messages)
      },
    } as MessageStore)
    const parsed = await hydrate(persistence, chatUrl('threadId=t1&limit=2'))
    expect(idsOf(parsed)).toEqual(['2', '3'])
    expect(parsed.page).toEqual({ truncated: true, cursor: '2' })
  })

  it('pages through the store when the cursor predates the first activity', async () => {
    const persistence = memoryPersistence()
    const inner = persistence.stores.messages
    await inner.saveThread('t1', [{ id: '3', role: 'user', content: 'three' }])
    await persistence.stores.activities.saveActivities('t1', [
      { id: 'act-1', activityType: 'PLAN', content: {}, index: 1 },
    ])
    persistence.stores.messages = defineMessageStore({
      loadThread(threadId, options) {
        if (options?.limit === undefined) {
          return inner.loadThread(threadId)
        }
        return Promise.resolve({
          messages: [{ id: '1', role: 'user', content: 'one' }],
          truncated: false as const,
        })
      },
      saveThread(threadId, messages) {
        return inner.saveThread(threadId, messages)
      },
    } as MessageStore)
    const parsed = await hydrate(
      persistence,
      chatUrl('threadId=t1&limit=2&before=adapter-cursor'),
    )
    expect(idsOf(parsed)).toEqual(['1'])
    expect(parsed.page).toEqual({ truncated: false })
  })

  it('treats a truncated MessagePage without a usable cursor as complete', async () => {
    const persistence = memoryPersistence()
    const inner = persistence.stores.messages
    persistence.stores.messages = defineMessageStore({
      loadThread(threadId, options) {
        if (options?.limit === undefined) {
          return inner.loadThread(threadId)
        }
        return Promise.resolve({
          messages: [
            { id: '2', role: 'assistant', content: 'two' },
            { id: '3', role: 'user', content: 'three' },
          ],
          truncated: true as const,
          cursor: '',
        })
      },
      saveThread(threadId, messages) {
        return inner.saveThread(threadId, messages)
      },
    } as MessageStore)
    const parsed = await hydrate(persistence, chatUrl('threadId=t1&limit=2'))
    expect(idsOf(parsed)).toEqual(['2', '3'])
    expect(parsed.page).toEqual({ truncated: false })
  })

  it('prefers chat-owned pending interrupts over foreign unbound interrupts when selecting interrupts.runId', async () => {
    const persistence = memoryPersistence()
    await persistence.stores.interrupts!.create({
      interruptId: 'foreign-1',
      runId: 'run-foreign',
      threadId: 't1',
      requestedAt: 1,
      payload: {
        id: 'foreign-1',
        reason: 'workflow_wait',
        message: 'External',
      },
    })
    await persistence.stores.interrupts!.create({
      interruptId: 'approval_tc1',
      runId: 'run-chat',
      threadId: 't1',
      requestedAt: 2,
      payload: {
        id: 'approval_tc1',
        reason: 'tool_approval',
        toolCallId: 'tc1',
        metadata: {
          'tanstack:interruptBinding': {
            v: 1,
            kind: 'tool-approval',
            interruptId: 'approval_tc1',
            interruptedRunId: 'run-chat',
            generation: 0,
            toolName: 'delete_order',
            toolCallId: 'tc1',
            originalArgs: { id: '1' },
          },
        },
      },
    })

    const parsed = await hydrate(persistence, chatUrl('threadId=t1'))
    expect(parsed.interrupts?.runId).toBe('run-chat')
    expect(parsed.interrupts?.pending.map((item) => item.id)).toEqual([
      'approval_tc1',
    ])
  })
})

describe('loadChat', () => {
  async function liveThread() {
    const persistence = await saveThread(threeTurnThread)
    await persistence.stores.runs.createOrResume({
      runId: 'run-live',
      threadId: 't1',
      startedAt: 1000,
    })
    await persistence.stores.interrupts.create({
      interruptId: 'int-1',
      runId: 'run-live',
      threadId: 't1',
      requestedAt: 1000,
      payload: { id: 'int-1', type: 'tool-approval' },
    })
    return persistence
  }

  it('returns the same data as the reconstructChat GET body', async () => {
    const persistence = await liveThread()

    const loaded = await loadChat(persistence, 't1')

    expect(idsOf(loaded)).toEqual(['1', '2', '3'])
    expect(loaded.activeRun).toEqual({ runId: 'run-live' })
    expect(loaded.interrupts).toEqual({
      runId: 'run-live',
      pending: [{ id: 'int-1', type: 'tool-approval' }],
    })
    expect(loaded.page).toBeUndefined()
    expect(loaded).toEqual(await hydrate(persistence, chatUrl()))
  })

  it('returns the same page as the GET for the same limit', async () => {
    const persistence = await liveThread()

    const loaded = await loadChat(persistence, 't1', { limit: 2 })

    expect(idsOf(loaded)).toEqual(['2', '3'])
    expect(loaded.page).toEqual({ truncated: true, cursor: '2' })
    expect(loaded).toEqual(
      await hydrate(persistence, chatUrl('threadId=t1&limit=2')),
    )
  })

  it('walks to the older window with the before cursor', async () => {
    const persistence = await saveThread(threeTurnThread)

    const older = await loadChat(persistence, 't1', { limit: 2, before: '2' })

    expect(idsOf(older)).toEqual(['1'])
    expect(older.page).toEqual({ truncated: false })
  })

  it('ignores an invalid limit and returns the full thread, like the GET', async () => {
    const persistence = await saveThread(threeTurnThread)

    const loaded = await loadChat(persistence, 't1', { limit: 0 })

    expect(idsOf(loaded)).toEqual(['1', '2', '3'])
    expect(loaded.page).toBeUndefined()
  })

  it('does not check access: it loads a thread that authorize would refuse', async () => {
    const persistence = await saveThread(threeTurnThread)
    const refused = await reconstructChat(persistence, new Request(chatUrl()), {
      authorize: () => false,
    })

    const loaded = await loadChat(persistence, 't1')

    expect(refused.status).toBe(403)
    expect(idsOf(loaded)).toEqual(['1', '2', '3'])
  })
})
