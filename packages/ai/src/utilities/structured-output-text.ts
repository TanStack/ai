/**
 * Parse JSON from a model/harness assistant string.
 * Strips a wrapping markdown fence when the whole payload is fenced.
 * If the model wrote prose first, take the last JSON object or array.
 */
export function parseJsonFromAssistantText(raw: string): unknown {
  const trimmed = raw.trim()
  if (trimmed === '') {
    throw new SyntaxError('Assistant text is empty')
  }

  let lastError: unknown
  const tryParse = (
    candidate: string,
  ): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(candidate) }
    } catch (error) {
      lastError = error
      return { ok: false }
    }
  }

  const wholeFence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)
  if (wholeFence?.[1]) {
    const res = tryParse(wholeFence[1].trim())
    if (res.ok) return res.value
  }

  const trimmedRes = tryParse(trimmed)
  if (trimmedRes.ok) return trimmedRes.value

  const lastFence = [
    ...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/g),
  ].at(-1)
  if (lastFence?.[1]) {
    const res = tryParse(lastFence[1].trim())
    if (res.ok) return res.value
  }

  const extracted = extractLastJsonSlice(trimmed)
  if (extracted !== undefined) {
    const res = tryParse(extracted)
    if (res.ok) return res.value
  }

  throw lastError instanceof Error
    ? lastError
    : new SyntaxError('No JSON object found in assistant text')
}

function extractLastJsonSlice(text: string): string | undefined {
  const stack: Array<{ open: '{' | '['; start: number }> = []
  const spans: Array<[number, number]> = []
  let inString = false
  let escaped = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{' || ch === '[') {
      stack.push({ open: ch, start: i })
    } else if (ch === '}' || ch === ']') {
      const expected = ch === '}' ? '{' : '['
      while (stack.length > 0) {
        const top = stack.pop()
        if (!top) break
        if (top.open === expected) {
          spans.push([top.start, i + 1])
          break
        }
      }
    }
  }

  for (let i = spans.length - 1; i >= 0; i--) {
    const span = spans[i]
    if (!span) continue
    const slice = text.slice(span[0], span[1])
    try {
      JSON.parse(slice)
      return slice
    } catch {
      // Try earlier balanced slice.
    }
  }
  return undefined
}

export function appendOutputSchemaInstruction(
  prompt: string,
  schema: unknown,
): string {
  return `${prompt}

Respond with a single JSON object that matches this JSON Schema. Do not wrap the object in markdown unless you must.

${JSON.stringify(schema)}`
}
