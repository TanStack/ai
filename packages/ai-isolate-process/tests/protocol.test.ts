import { describe, expect, it } from 'vitest'
import {
  LineReader,
  MAX_LOG_CHARS,
  MAX_MESSAGE_BYTES,
  MAX_TOTAL_BYTES,
  ProtocolError,
  parseExecutorMessage,
} from '../src/protocol'

function readAll(
  chunks: Array<string | Buffer>,
  maxMessages = 100,
): Array<unknown> {
  const messages: Array<unknown> = []
  const reader = new LineReader((m) => messages.push(m), maxMessages)
  for (const chunk of chunks) reader.push(Buffer.from(chunk))
  return messages
}

describe('LineReader', () => {
  it('reads one message per line', () => {
    expect(readAll(['{"a":1}\n{"b":2}\n'])).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('joins a message that arrives in pieces, even inside a multi-byte character', () => {
    const bytes = Buffer.from('{"text":"héllo €"}\n')
    const cut = bytes.indexOf(0xc3) + 1 // between the two bytes of "é"
    expect(readAll([bytes.subarray(0, cut), bytes.subarray(cut)])).toEqual([
      { text: 'héllo €' },
    ])
  })

  it('keeps an unfinished line until its newline arrives', () => {
    const messages: Array<unknown> = []
    const reader = new LineReader((m) => messages.push(m), 10)
    reader.push(Buffer.from('{"a"'))
    expect(messages).toEqual([])
    reader.push(Buffer.from(':1}\n'))
    expect(messages).toEqual([{ a: 1 }])
  })

  it.each([
    ['text that is not JSON', 'not json\n'],
    ['an empty line', '\n'],
    ['a truncated document', '{"a":\n'],
  ])('rejects %s', (_name, input) => {
    expect(() => readAll([input])).toThrow(ProtocolError)
  })

  it('rejects a line that is longer than a message may be, before it ends', () => {
    const reader = new LineReader(() => {}, 10)
    const piece = Buffer.alloc(8 * 1024 * 1024, 0x78)
    expect(() => {
      for (let sent = 0; sent <= MAX_MESSAGE_BYTES; sent += piece.length)
        reader.push(piece)
    }).toThrow(/larger than/)
  })

  it('rejects a long line that does end', () => {
    const reader = new LineReader(() => {}, 10)
    reader.push(Buffer.alloc(MAX_MESSAGE_BYTES, 0x78))
    expect(() => reader.push(Buffer.from('xx\n'))).toThrow(/larger than/)
  })

  it('rejects more messages than allowed', () => {
    expect(() => readAll(['1\n2\n3\n'], 2)).toThrow(/more than 2 messages/)
    expect(readAll(['1\n2\n'], 2)).toEqual([1, 2])
  })

  it('rejects more bytes than one executor may send in its life', () => {
    const reader = new LineReader(() => {}, 1_000_000)
    const line = Buffer.from(`"${'x'.repeat(1024 * 1024)}"\n`)
    expect(() => {
      for (let sent = 0; sent <= MAX_TOTAL_BYTES; sent += line.length)
        reader.push(line)
    }).toThrow(/more than \d+ bytes/)
  })

  it('does not buffer a message that was already handed over', () => {
    const reader = new LineReader(() => {}, 1_000_000)
    // 40 MiB in total, as 1 MiB messages: far above the limit for one message, so it must not add up.
    const line = Buffer.from(`"${'x'.repeat(1024 * 1024 - 3)}"\n`)
    for (let i = 0; i < 40; i++) reader.push(line)
  })
})

describe('parseExecutorMessage', () => {
  it('accepts the three messages an executor sends', () => {
    expect(parseExecutorMessage({ type: 'ready' })).toEqual({ type: 'ready' })
    expect(
      parseExecutorMessage({
        type: 'call',
        id: 3,
        name: 'ping',
        args: { a: 1 },
      }),
    ).toEqual({
      type: 'call',
      id: 3,
      name: 'ping',
      args: { a: 1 },
    })
    expect(
      parseExecutorMessage({
        type: 'done',
        result: { success: true, value: [1], logs: ['a'] },
      }),
    ).toEqual({
      type: 'done',
      result: { success: true, value: [1], logs: ['a'] },
    })
  })

  it.each([
    ['null', null],
    ['a string', 'ready'],
    ['an array', []],
    ['a number', 5],
    ['an unknown type', { type: 'run' }],
    ['no type', {}],
    ['a call with a string id', { type: 'call', id: '1', name: 'ping' }],
    ['a call with a fractional id', { type: 'call', id: 1.5, name: 'ping' }],
    [
      'a call with an id above the safe range',
      { type: 'call', id: 2 ** 60, name: 'ping' },
    ],
    ['a call without a name', { type: 'call', id: 1 }],
    [
      'a call with a name that is not text',
      { type: 'call', id: 1, name: { toString: 1 } },
    ],
    ['a done without a result', { type: 'done' }],
    ['a done with a number as the result', { type: 'done', result: 5 }],
    ['a result without a success flag', { type: 'done', result: { value: 1 } }],
    [
      'a result whose success flag is text',
      { type: 'done', result: { success: 'true' } },
    ],
  ])('rejects %s', (_name, message) => {
    expect(() => parseExecutorMessage(message)).toThrow(ProtocolError)
  })

  it('keeps only the fields the host uses', () => {
    const parsed = parseExecutorMessage({
      type: 'done',
      extra: 'dropped',
      result: {
        success: true,
        value: 1,
        logs: [],
        extra: 'dropped',
        calls: [1],
      },
    })
    expect(parsed).toEqual({
      type: 'done',
      result: { success: true, value: 1, logs: [] },
    })
  })

  it('repairs an error whose fields have the wrong types', () => {
    const parsed = parseExecutorMessage({
      type: 'done',
      result: {
        success: false,
        error: { name: { x: 1 }, message: 42, stack: [], code: {} },
        logs: 'x',
      },
    })
    expect(parsed).toEqual({
      type: 'done',
      result: {
        success: false,
        error: { name: 'Error', message: 'Execution failed' },
        logs: [],
      },
    })
  })

  it('cuts long error fields and long console output', () => {
    const parsed = parseExecutorMessage({
      type: 'done',
      result: {
        success: false,
        error: { name: 'N'.repeat(10_000), message: 'm'.repeat(1_000_000) },
        logs: Array.from({ length: 50 }, () => 'x'.repeat(10_000)),
      },
    })
    if (parsed.type !== 'done') throw new Error('expected a done message')
    expect(parsed.result.error?.name.length).toBe(256)
    expect(parsed.result.error?.message.length).toBe(64 * 1024)
    const characters = (parsed.result.logs ?? []).reduce(
      (sum, line) => sum + line.length,
      0,
    )
    expect(characters).toBeLessThan(MAX_LOG_CHARS + 100)
    expect(parsed.result.logs?.at(-1)).toMatch(/\[truncated\]$/)
  })

  it('drops console lines that are not text', () => {
    const parsed = parseExecutorMessage({
      type: 'done',
      result: { success: true, logs: ['a', 1, null, { x: 1 }, 'b'] },
    })
    expect(parsed).toEqual({
      type: 'done',
      result: { success: true, value: undefined, logs: ['a', 'b'] },
    })
  })
})
