import { describe, expect, it } from 'vitest'
import { wrapReplayCode } from '../src'
import type { ReplayResult } from '../src/replay'

async function runRound(wrapped: string) {
  const { json } = await new Function(`return ${wrapped.trim()}`)()
  return JSON.parse(json)
}

/** Runs `code` like the driver does: again and again, until no tool is missing. */
async function replay(code: string) {
  const tools = [{ name: 'echo' }, { name: 'fail' }]
  const calls: Array<string> = []
  const toolResults: Record<string, ReplayResult> = {}

  for (let round = 0; round < 10; round++) {
    const result: {
      status: string
      value?: unknown
      toolCalls: Array<{ id: string; name: string; args: { n: number } }>
    } = await runRound(wrapReplayCode(code, tools, toolResults))
    if (result.status !== 'need_tools') {
      return { value: result.status === 'done' && result.value, calls }
    }
    for (const { id, name, args } of result.toolCalls) {
      const { n } = args
      calls.push(`${name} ${n}`)
      toolResults[id] =
        name === 'echo'
          ? { success: true, value: { n } }
          : { success: false, error: 'boom' }
    }
  }
  throw new Error('Replay did not finish')
}

describe('wrapReplayCode', () => {
  it.each([undefined, {}])(
    'uses empty arguments for a call without input (cache: %j)',
    async (cache) => {
      const wrapped = wrapReplayCode(
        'return fetchData()',
        [{ name: 'fetchData' }],
        cache,
      )
      expect(await runRound(wrapped)).toMatchObject({
        toolCalls: [{ id: 'tc_0', name: 'fetchData', args: {} }],
      })
    },
  )

  it.each(['return', 'class', 'function', 'if', 'await', 'import'])(
    'rejects the reserved name %s',
    (name) => {
      expect(() => wrapReplayCode('', [{ name }])).toThrow(
        /reserved JavaScript keyword/,
      )
    },
  )

  it('prints errors, and values that JSON cannot hold', async () => {
    const wrapped = wrapReplayCode(
      `
      const loop = {};
      loop.self = loop;
      console.log('user', { id: 1 }, [2], null, undefined);
      console.error('failed', new TypeError('boom'));
      console.warn(loop);
      console.info(1n);
      class Unprintable extends Error {
        toString() { throw 1 }
        get [Symbol.toStringTag]() { throw 1 }
      }
      console.log(new Unprintable(), Object.assign(() => {}, { toString() { throw 1 } }));
    `,
      [],
    )
    const result = await runRound(wrapped)

    expect(result).toMatchObject({ status: 'done', success: true })
    expect(result.logs).toEqual([
      'user {"id":1} [2] null undefined',
      'ERROR: failed TypeError: boom',
      'WARN: [object Object]',
      'INFO: 1',
      '[Unserializable] [Unserializable]',
    ])
  })

  it.each([
    [
      'a tool call in try/catch',
      `try { return await echo({ n: 1 }) } catch (e) { return e.message }`,
      { value: { n: 1 }, calls: ['echo 1'] },
    ],
    [
      'a tool that fails in try/catch',
      `try { return await fail({ n: 1 }) } catch (e) { return e.message }`,
      { value: 'boom', calls: ['fail 1'] },
    ],
    [
      'a retry loop',
      `for (let i = 0; i < 3; i++) {
        try { return await echo({ n: i }) } catch {}
      }`,
      { value: { n: 0 }, calls: ['echo 0'] },
    ],
    [
      'a catch block that calls a tool',
      `try { return await echo({ n: 1 }) } catch { return echo({ n: 2 }) }`,
      { value: { n: 1 }, calls: ['echo 1'] },
    ],
    [
      'Promise.allSettled',
      `const all = await Promise.allSettled([echo({ n: 1 }), fail({ n: 2 })]);
      return all.map((result) => result.status)`,
      { value: ['fulfilled', 'rejected'], calls: ['echo 1', 'fail 2'] },
    ],
    [
      'a tool call without await',
      `echo({ n: 1 }); return 'done'`,
      { value: 'done', calls: ['echo 1'] },
    ],
    [
      'an input that changes after the call',
      `const input = { n: 1 };
      const first = echo(input);
      input.n = 2;
      return Promise.all([first, echo(input)])`,
      { value: [{ n: 1 }, { n: 2 }], calls: ['echo 1', 'echo 2'] },
    ],
    [
      'an input that JSON cannot hold',
      `try { return await echo({ n: 1n }) } catch { return echo({ n: 2 }) }`,
      { value: { n: 2 }, calls: ['echo 2'] },
    ],
    [
      'two chains that run at the same time',
      `const first = async () => { await echo({ n: 1 }); return echo({ n: 2 }) };
      const second = async () => { await null; return echo({ n: 3 }) };
      return Promise.all([first(), second()])`,
      { value: [{ n: 2 }, { n: 3 }], calls: ['echo 1', 'echo 2', 'echo 3'] },
    ],
  ])('replays %s', async (_title, code, expected) => {
    expect(await replay(code)).toEqual(expected)
  })
})
