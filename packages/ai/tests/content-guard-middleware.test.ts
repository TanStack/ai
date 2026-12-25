import { describe, expect, it, vi } from 'vitest'
import { chat } from '../src/activities/chat/index'
import { contentGuardMiddleware } from '../src/middlewares/content-guard'
import type { ChatMiddleware } from '../src/activities/chat/middleware/types'
import type { StreamChunk } from '../src/types'
import type { AdapterYieldChunk } from '../src/utilities/adapter-yield-chunk'
import { ev, createMockAdapter, collectChunks, getDeltas } from './test-utils'

function cumulativeTextChunks(
  deltas: Array<string>,
  messageId = 'msg-1',
): Array<AdapterYieldChunk> {
  let content = ''
  const chunks: Array<AdapterYieldChunk> = [ev.textStart(messageId)]
  for (const delta of deltas) {
    content += delta
    chunks.push({ ...ev.textContent(delta, messageId), content })
  }
  chunks.push(ev.textEnd(messageId))
  return chunks
}

describe('contentGuardMiddleware', () => {
  describe('delta strategy', () => {
    it('should replace regex pattern in delta', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('My SSN is 123-45-6789'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [
              { pattern: /\d{3}-\d{2}-\d{4}/g, replacement: '[REDACTED]' },
            ],
            strategy: 'delta',
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas.join('')).toBe('My SSN is [REDACTED]')
    })

    it('should apply custom function rule', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('hello world'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ fn: (text) => text.toUpperCase() }],
            strategy: 'delta',
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas.join('')).toBe('HELLO WORLD')
    })

    it('should compose multiple rules in order', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('foo bar baz'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [
              { pattern: /foo/g, replacement: 'AAA' },
              { fn: (text) => text.toLowerCase() },
            ],
            strategy: 'delta',
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas.join('')).toBe('aaa bar baz')
    })

    it('should drop chunk when blockOnMatch is true and content changed', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('safe content'),
            ev.textContent('bad word here'),
            ev.textContent('more safe content'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /bad/g, replacement: '***' }],
            strategy: 'delta',
            blockOnMatch: true,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas).toEqual(['safe content', 'more safe content'])
    })

    it('should pass through non-text chunks unchanged', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('hello'),
            ev.toolStart('tc-1', 'myTool'),
            ev.toolArgs('tc-1', '{}'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ fn: (text) => text.toUpperCase() }],
            strategy: 'delta',
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const toolChunks = chunks.filter((c) => c.type === 'TOOL_CALL_START')
      expect(toolChunks).toHaveLength(1)
    })

    it('should call onFiltered callback when content is modified', async () => {
      const onFiltered = vi.fn()
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('replace me'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /me/g, replacement: 'you' }],
            strategy: 'delta',
            onFiltered,
          }),
        ],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)
      expect(onFiltered).toHaveBeenCalledTimes(1)
      expect(onFiltered).toHaveBeenCalledWith(
        expect.objectContaining({
          original: 'replace me',
          filtered: 'replace you',
          strategy: 'delta',
        }),
      )
    })

    it('should not call onFiltered when content is unchanged', async () => {
      const onFiltered = vi.fn()
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('safe text'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /badword/g, replacement: '***' }],
            strategy: 'delta',
            onFiltered,
          }),
        ],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)
      expect(onFiltered).not.toHaveBeenCalled()
    })

    it('should strip cumulative content on subsequent unmatched chunks after redaction', async () => {
      const { adapter } = createMockAdapter({
        chatStreamFn: async function* () {
          yield ev.runStarted()
          for (const c of cumulativeTextChunks([
            'SSN: 123-45-6789',
            ' is on file.',
          ])) {
            yield c
          }
          yield ev.runFinished('stop')
        },
      })

      const downstream: Array<{
        delta: string
        hasContent: boolean
        content: unknown
      }> = []
      const observer: ChatMiddleware = {
        name: 'downstream-observer',
        onChunk(_ctx, chunk) {
          if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
            downstream.push({
              delta: chunk.delta,
              hasContent: 'content' in chunk,
              content: Reflect.get(chunk, 'content'),
            })
          }
        },
      }

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [
              { pattern: /\d{3}-\d{2}-\d{4}/g, replacement: '[REDACTED]' },
            ],
            strategy: 'delta',
          }),
          observer,
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      expect(getDeltas(chunks)).toEqual(['SSN: [REDACTED]', ' is on file.'])
      expect(downstream).toEqual([
        { delta: 'SSN: [REDACTED]', hasContent: false, content: undefined },
        { delta: ' is on file.', hasContent: false, content: undefined },
      ])
    })

    it('should strip cumulative content on subsequent unmatched chunks after blockOnMatch drop', async () => {
      const { adapter } = createMockAdapter({
        chatStreamFn: async function* () {
          yield ev.runStarted()
          for (const c of cumulativeTextChunks([
            'Hello ',
            'secret-token',
            ' world',
          ])) {
            yield c
          }
          yield ev.runFinished('stop')
        },
      })

      const downstream: Array<{
        delta: string
        hasContent: boolean
        content: unknown
      }> = []
      const observer: ChatMiddleware = {
        name: 'downstream-observer',
        onChunk(_ctx, chunk) {
          if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
            downstream.push({
              delta: chunk.delta,
              hasContent: 'content' in chunk,
              content: Reflect.get(chunk, 'content'),
            })
          }
        },
      }

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /secret-token/g, replacement: '[BLOCKED]' }],
            strategy: 'delta',
            blockOnMatch: true,
          }),
          observer,
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      expect(getDeltas(chunks)).toEqual(['Hello ', ' world'])
      expect(downstream).toEqual([
        { delta: 'Hello ', hasContent: false, content: undefined },
        { delta: ' world', hasContent: false, content: undefined },
      ])
    })

    it.each([false, true])(
      'should keep stripping cumulative content after TEXT_MESSAGE_END when a later block continues accumulating (blockOnMatch=%s)',
      async (blockOnMatch) => {
        const { adapter } = createMockAdapter({
          chatStreamFn: async function* () {
            yield ev.runStarted()
            // Matches Anthropic multi-block / refusal-fallback streams where
            // TEXT_MESSAGE_END closes a block while cumulative `content` keeps
            // growing across the reopened text block.
            yield ev.textStart('msg-1')
            yield {
              ...ev.textContent('Partial ', 'msg-1'),
              content: 'Partial ',
            }
            yield ev.textEnd('msg-1')
            yield ev.textStart('msg-1')
            yield {
              ...ev.textContent('answer.', 'msg-1'),
              content: 'Partial answer.',
            }
            yield ev.textEnd('msg-1')
            yield ev.runFinished('stop')
          },
        })

        const downstream: Array<{
          delta: string
          hasContent: boolean
          content: unknown
        }> = []
        const observer: ChatMiddleware = {
          name: 'downstream-observer',
          onChunk(_ctx, chunk) {
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
              downstream.push({
                delta: chunk.delta,
                hasContent: 'content' in chunk,
                content: Reflect.get(chunk, 'content'),
              })
            }
          },
        }

        const stream = chat({
          threadId: 'thread-1',
          adapter,
          messages: [{ role: 'user', content: 'Hi' }],
          middleware: [
            contentGuardMiddleware({
              rules: [{ pattern: /Partial/g, replacement: '[REDACTED]' }],
              strategy: 'delta',
              blockOnMatch,
            }),
            observer,
          ],
        })

        await collectChunks(stream as AsyncIterable<StreamChunk>)
        expect(downstream).toEqual(
          blockOnMatch
            ? [{ delta: 'answer.', hasContent: false, content: undefined }]
            : [
                {
                  delta: '[REDACTED] ',
                  hasContent: false,
                  content: undefined,
                },
                { delta: 'answer.', hasContent: false, content: undefined },
              ],
        )
      },
    )

    it('should pass through plain spec chunks by reference and skip onFiltered when only stripping content', async () => {
      const onFiltered = vi.fn()
      const { adapter } = createMockAdapter({
        chatStreamFn: async function* () {
          yield ev.runStarted()
          yield ev.textStart('msg-1')
          yield {
            ...ev.textContent('safe ', 'msg-1'),
            content: 'safe ',
          }
          yield ev.textContent('plain-tail', 'msg-1')
          yield ev.textEnd('msg-1')
          yield ev.runFinished('stop')
        },
      })

      const inboundByDelta = new Map<string, StreamChunk>()
      const seenChunks: Array<{
        delta: string
        sameRef: boolean
        hasContent: boolean
        content: unknown
      }> = []

      const beforeGuard: ChatMiddleware = {
        name: 'before-guard',
        onChunk(_ctx, chunk) {
          if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
            inboundByDelta.set(chunk.delta, chunk)
          }
        },
      }
      const afterGuard: ChatMiddleware = {
        name: 'after-guard',
        onChunk(_ctx, chunk) {
          if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
            seenChunks.push({
              delta: chunk.delta,
              sameRef: inboundByDelta.get(chunk.delta) === chunk,
              hasContent: 'content' in chunk,
              content: Reflect.get(chunk, 'content'),
            })
          }
        },
      }

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          beforeGuard,
          contentGuardMiddleware({
            rules: [{ pattern: /secret/g, replacement: '[REDACTED]' }],
            strategy: 'delta',
            onFiltered,
          }),
          afterGuard,
        ],
      })
      await collectChunks(stream as AsyncIterable<StreamChunk>)

      expect(onFiltered).not.toHaveBeenCalled()
      expect(seenChunks).toEqual([
        {
          delta: 'safe ',
          sameRef: false,
          hasContent: false,
          content: undefined,
        },
        {
          delta: 'plain-tail',
          sameRef: true,
          hasContent: false,
          content: undefined,
        },
      ])
    })
  })

  describe('buffered strategy', () => {
    it('should catch patterns spanning chunk boundaries', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('My SSN is 123', 'msg-1'),
            ev.textContent('-45-6789 thanks', 'msg-1'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [
              { pattern: /\d{3}-\d{2}-\d{4}/g, replacement: '[REDACTED]' },
            ],
            strategy: 'buffered',
            bufferSize: 20,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      const text = deltas.join('')
      expect(text).toBe('My SSN is [REDACTED] thanks')
      expect(text).not.toMatch(/\d{3}-\d{2}-\d{4}/)
    })

    it('applies a later rule to the original text across deltas', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('hello token', 'msg-1'),
            ev.textContent('s', 'msg-1'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [
              { pattern: /token(?!s)/g, replacement: 'XXXXX' },
              { pattern: /tokens/g, replacement: '[REDACTED]' },
            ],
            strategy: 'buffered',
            bufferSize: 6,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      expect(getDeltas(chunks).join('')).toBe('hello [REDACTED]')
    })

    it('should flush remaining buffer on stream end', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('hello world', 'msg-1'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /world/g, replacement: 'earth' }],
            strategy: 'buffered',
            bufferSize: 50,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas.join('')).toBe('hello earth')
    })

    it('should respect custom bufferSize', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('This is a test hello', 'msg-1'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /hello/g, replacement: 'WORLD' }],
            strategy: 'buffered',
            bufferSize: 5,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas.join('')).toBe('This is a test WORLD')
    })

    it('should handle short content smaller than bufferSize', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('hi', 'msg-1'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /hi/g, replacement: 'bye' }],
            strategy: 'buffered',
            bufferSize: 50,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas.join('')).toBe('bye')
    })

    it('should drop chunks with blockOnMatch in buffered mode', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('this has a badword in it', 'msg-1'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /badword/g, replacement: '***' }],
            strategy: 'buffered',
            bufferSize: 50,
            blockOnMatch: true,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas.join('')).toBe('')
    })

    it('should call onFiltered for buffered strategy', async () => {
      const onFiltered = vi.fn()
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('secret 123-45-6789', 'msg-1'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [
              { pattern: /\d{3}-\d{2}-\d{4}/g, replacement: '[REDACTED]' },
            ],
            strategy: 'buffered',
            bufferSize: 50,
            onFiltered,
          }),
        ],
      })

      await collectChunks(stream as AsyncIterable<StreamChunk>)
      expect(onFiltered).toHaveBeenCalled()
      const call = onFiltered.mock.calls[0]![0]
      expect(call.strategy).toBe('buffered')
      expect(call.filtered).toContain('[REDACTED]')
    })

    it('should pass through non-text chunks in buffered mode', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('hello', 'msg-1'),
            ev.toolStart('tc-1', 'myTool'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ fn: (t) => t.toUpperCase() }],
            strategy: 'buffered',
            bufferSize: 50,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const toolChunks = chunks.filter((c) => c.type === 'TOOL_CALL_START')
      expect(toolChunks).toHaveLength(1)
    })

    it('should handle length-changing replacements correctly', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('aaa bbb aaa', 'msg-1'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /aaa/g, replacement: 'X' }],
            strategy: 'buffered',
            bufferSize: 5,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas.join('')).toBe('X bbb X')
    })

    it('should flush buffer on message boundary change', async () => {
      const { adapter } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('hello secret', 'msg-1'),
            ev.textContent('new message', 'msg-2'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream = chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [
          contentGuardMiddleware({
            rules: [{ pattern: /secret/g, replacement: '***' }],
            strategy: 'buffered',
            bufferSize: 50,
          }),
        ],
      })

      const chunks = await collectChunks(stream as AsyncIterable<StreamChunk>)
      const deltas = getDeltas(chunks)
      expect(deltas.join('')).toBe('hello ***new message')
    })
  })

  describe('middleware reuse', () => {
    it('should reset state between chat() calls', async () => {
      const guard = contentGuardMiddleware({
        rules: [{ pattern: /secret/g, replacement: '***' }],
        strategy: 'buffered',
        bufferSize: 50,
      })

      // First call
      const { adapter: adapter1 } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('my secret data', 'msg-1'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream1 = chat({
        threadId: 'thread-1',
        adapter: adapter1,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [guard],
      })

      const chunks1 = await collectChunks(stream1 as AsyncIterable<StreamChunk>)
      expect(getDeltas(chunks1).join('')).toBe('my *** data')

      // Second call with same middleware instance
      const { adapter: adapter2 } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textContent('another secret here', 'msg-2'),
            ev.runFinished('stop'),
          ],
        ],
      })

      const stream2 = chat({
        threadId: 'thread-1',
        adapter: adapter2,
        messages: [{ role: 'user', content: 'Hi' }],
        middleware: [guard],
      })

      const chunks2 = await collectChunks(stream2 as AsyncIterable<StreamChunk>)
      expect(getDeltas(chunks2).join('')).toBe('another *** here')
    })
  })
})
