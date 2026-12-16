import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import type { Page } from '@playwright/test'
import type { ActionResolver, ResolvedAction } from '@tanstack/ai-computer-use'

/** One answer of the fast resolver: an action, or a hand-over to the model. */
export type FastDecision = {
  resolved: boolean
  reason: string
  ms: number
  choice?: string
  apiMs?: number
}

const choice = z.enum(['start', 'left', 'right', 'unsure'])
const result = z.object({
  answers: z.tuple([z.object({ name: z.literal('button'), choice })]),
})

// The OpenAI evaluate adapter currently stringifies state. Send real PNG
// input to Decisions and keep its answer inside a small set of choices.
export async function visionChoice(frame: Uint8Array, signal: AbortSignal) {
  const response = await fetch('https://api.openai.com/v1/decisions', {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    headers: {
      Authorization: 'Bearer ' + process.env.OPENAI_API_KEY?.trim(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-6-luna',
      input: [
        {
          role: 'user',
          content: [
            {
              type: 'input_image',
              image_url:
                'data:image/png;base64,' +
                Buffer.from(frame).toString('base64'),
            },
          ],
        },
      ],
      questions: [
        {
          name: 'button',
          type: 'choice',
          instructions:
            'Select start if only the Start button is visible. Otherwise select the position of the single green button in the pair. If neither applies or uncertain, select unsure.',
          choices: choice.options.map((value) => ({ value })),
        },
      ],
    }),
  })
  if (!response.ok) throw new Error('Decisions HTTP ' + response.status)
  return result.parse(await response.json()).answers[0].choice
}

// Locate candidate controls in the PNG. Never read the live DOM or fixture.
async function scan(page: Page, bytes: Uint8Array) {
  const image = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64')
  return page.evaluate(async (src) => {
    const frame = new Image()
    frame.src = src
    await frame.decode()
    const canvas = document.createElement('canvas')
    canvas.width = frame.width
    canvas.height = frame.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(frame, 0, 0)
    const { data, width, height } = ctx.getImageData(
      0,
      0,
      frame.width,
      frame.height,
    )
    // ponytail: an 8 px grid and two colors only cover the benchmark controls.
    const step = 8
    const cols = Math.ceil(width / step)
    const rows = Math.ceil(height / step)
    const kinds = new Uint8Array(cols * rows) // 1 = green target, 2 = control
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = (row * step * width + col * step) * 4
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
        if (r < 40 && g > 100 && b < 100) kinds[row * cols + col] = 1
        else if (
          Math.abs(r - 226) < 8 &&
          Math.abs(g - 232) < 8 &&
          Math.abs(b - 240) < 8
        ) {
          kinds[row * cols + col] = 2
        }
      }
    }
    const seen = new Uint8Array(kinds.length)
    const regions: Array<{ kind: number; x: number; y: number }> = []
    for (let first = 0; first < kinds.length; first++) {
      if (!kinds[first] || seen[first]) continue
      const stack = [first]
      seen[first] = 1
      let cells = 0
      let sumX = 0
      let sumY = 0
      while (stack.length) {
        const cell = stack.pop()!
        const row = Math.floor(cell / cols)
        const col = cell % cols
        cells++
        sumX += col
        sumY += row
        for (const [dr, dc] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const r = row + dr
          const c = col + dc
          const next = r * cols + c
          const inside = r >= 0 && r < rows && c >= 0 && c < cols
          if (inside && !seen[next] && kinds[next] === kinds[first]) {
            seen[next] = 1
            stack.push(next)
          }
        }
      }
      // Ignore regions smaller than about 28 x 28 px.
      if (cells < 12) continue
      regions.push({
        kind: kinds[first],
        x: Math.round((sumX / cells) * step),
        y: Math.round((sumY / cells) * step),
      })
    }
    return {
      targets: regions.filter((r) => r.kind === 1),
      controls: regions.filter((r) => r.kind === 2),
    }
  }, image)
}

/**
 * An `actionResolver` with bounded choices from the observed frame: observe,
 * click the one green target after a fresh frame agrees, or wait while no
 * control shows. It hands every other turn to the reasoning model.
 * With chain enabled, it can also handle the initial Start click.
 */
export function fastResolver({
  page,
  prompt,
  fastMs,
  decisions,
  choose,
  chain = false,
}: {
  page: Page
  prompt: string
  /** Simulated latency of one fast model call. */
  fastMs: number
  /** Each answer of the resolver, for the report. */
  decisions: Array<FastDecision>
  choose?: typeof visionChoice
  chain?: boolean
}): ActionResolver {
  // The prompt does not change, so one refusal holds for the whole task.
  let outOfSkill = false
  let started = false
  const inSkill = /green button/i.test(prompt)
  return async ({ frame, screenshot, signal }) => {
    if (outOfSkill) return undefined
    const start = performance.now()
    let answer: z.infer<typeof choice> | undefined
    let apiMs: number | undefined
    const decide = async (): Promise<{
      action?: ResolvedAction
      reason: string
    }> => {
      if (!choose) await sleep(fastMs, undefined, { signal })
      if (!frame) return { action: { type: 'screenshot' }, reason: 'observe' }
      if (!inSkill) {
        outOfSkill = true
        return { reason: 'novel task' }
      }
      const before = await scan(page, frame)
      if (before.targets.length > 1) return { reason: 'ambiguous' }
      if (
        !before.targets.length &&
        !before.controls.length &&
        /\bwait\b/i.test(prompt)
      ) {
        return { action: { type: 'screenshot' }, reason: 'wait' }
      }
      const startButton =
        chain &&
        !started &&
        /click start/i.test(prompt) &&
        !before.targets.length &&
        before.controls.length === 1
      const candidate = startButton ? before.controls[0] : before.targets[0]
      if (candidate) {
        if (choose) {
          if (!startButton && before.controls.length !== 1)
            return { reason: 'ambiguous' }
          const sentAt = performance.now()
          try {
            answer = await choose(frame, signal)
          } catch (error) {
            signal.throwIfAborted()
            outOfSkill = true
            return {
              reason:
                error instanceof Error &&
                error.message.startsWith('Decisions HTTP')
                  ? error.message
                  : 'vision unavailable',
            }
          } finally {
            apiMs = performance.now() - sentAt
          }
          const expected = startButton
            ? 'start'
            : candidate.x < before.controls[0].x
              ? 'left'
              : 'right'
          if (answer !== expected) return { reason: 'uncertain' }
        }
        const now = await scan(page, await screenshot())
        const matches = startButton ? now.controls : now.targets
        const target = matches[0]
        if (
          matches.length !== 1 ||
          now.controls.length !== before.controls.length ||
          now.targets.length !== before.targets.length ||
          Math.hypot(candidate.x - target.x, candidate.y - target.y) > 10
        )
          return { reason: 'stale' }
        started = true
        return {
          action: { type: 'click', x: target.x, y: target.y },
          reason: startButton ? 'start' : 'target',
        }
      }
      return { reason: 'novel state' }
    }
    const { action, reason } = await decide()
    decisions.push({
      resolved: !!action,
      choice: answer,
      apiMs,
      reason,
      ms: performance.now() - start,
    })
    return action
  }
}
