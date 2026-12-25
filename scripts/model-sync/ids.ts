/**
 * Model id helpers for the sync and convert scripts.
 *
 * OpenRouter marks routing aliases with a leading `~`
 * (`~anthropic/claude-haiku-latest`). The `~` is mapped to `_` only in the
 * generated constant name so the file is valid JS.
 */

const CONST_NAME_RE = /^[A-Z_][A-Z0-9_]*$/

/**
 * The constant name for a model id. Throws on an id that cannot be a JS
 * identifier, so an id with a quote or a newline never reaches source.
 */
export function toModelConstName(modelId: string): string {
  const constName = modelId
    .replaceAll('~', '_')
    .replaceAll('/', '_')
    .replaceAll('-', '_')
    .replaceAll('.', '_')
    .replaceAll(':', '_')
    .toUpperCase()

  if (!CONST_NAME_RE.test(constName)) {
    throw new Error(
      `Generated constant name is not a valid JS identifier: ${JSON.stringify(
        constName,
      )} (from model id ${JSON.stringify(modelId)}).`,
    )
  }

  return constName
}
