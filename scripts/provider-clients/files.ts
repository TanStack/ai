import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

/** The modelschemas error codes that mean "no document for this provider". */
const SKIP_CODES = new Set([
  'missing_connect',
  'no_endpoints',
  'unknown_provider',
])

/**
 * The reason a provider is skipped, or `undefined` when its document can be
 * used. Any other failure is an error, not a skip.
 */
export function docSkipReason(status: number, body: string) {
  if (status >= 200 && status < 300) return undefined
  try {
    const code: unknown = JSON.parse(body)?.error?.code
    return typeof code === 'string' && SKIP_CODES.has(code) ? code : undefined
  } catch {
    return undefined
  }
}

/** Every file under `dir` (dot directories included), by relative path. */
export async function readTree(dir: string) {
  const files: Record<string, string> = {}
  const entries = await readdir(dir, {
    recursive: true,
    withFileTypes: true,
  }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    files[relative(dir, path)] = await readFile(path, 'utf8')
  }
  return files
}

export async function writeTree(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), text)
  }
}

// A JSON-only run omits sse.ts. A types-only run emits no runtime at all.
// The shared entry point still exports both clients for skipped providers.
export function completeRuntime(
  generated: Record<string, string>,
  committed: Record<string, string>,
) {
  const runtime = { ...generated }
  for (const file of [
    'client.ts',
    'core.ts',
    'serializers.ts',
    'standardSchema.ts',
    'sse.ts',
  ]) {
    const content = generated[file] ?? committed[file]
    if (content === undefined)
      throw new Error(`Missing Kubb runtime file: ${file}`)
    runtime[file] = content
  }
  return runtime
}

/** The files that differ between the expected and the committed tree. */
export function diffFiles(
  expected: Record<string, string>,
  actual: Record<string, string>,
) {
  const changes: Array<{
    path: string
    kind: 'added' | 'changed' | 'removed'
  }> = []
  for (const [path, text] of Object.entries(expected)) {
    if (!(path in actual)) changes.push({ path, kind: 'added' })
    else if (actual[path] !== text) changes.push({ path, kind: 'changed' })
  }
  for (const path of Object.keys(actual)) {
    if (!(path in expected)) changes.push({ path, kind: 'removed' })
  }
  return changes
}

/**
 * Parses an OpenAPI document and drops `format: byte`. Kubb types it as
 * `Blob`, but OpenAPI defines it as a base64 string, which is what the APIs
 * take in JSON. The OpenAI SDK sends numeric seeds. Kubb turns int64
 * into bigint, which JSON.stringify cannot encode.
 */
export function parseDoc(text: string): OpenApiDoc {
  return JSON.parse(text, (key, value: unknown) => {
    if (typeof value !== 'object' || value === null || !('format' in value))
      return value
    if (
      value.format !== 'byte' &&
      !(key === 'seed' && value.format === 'int64')
    )
      return value
    const { format: _format, ...rest } = value
    return rest
  })
}

interface OpenApiDoc {
  components?: { schemas?: Record<string, Record<string, unknown>> }
}

/**
 * Adds a schema named `name` to an activity document: one required property
 * per model id (from `x-modelschemas-model`) holding `{ input, output }`
 * refs to that model's own schemas. Kubb then writes the map with the right
 * type names. Returns `undefined` when the document has no per-model
 * schemas.
 */
export function withEndpointMap(doc: OpenApiDoc, name: string) {
  const schemas = doc.components?.schemas ?? {}
  const models = new Map<string, { input?: string; output?: string }>()
  for (const [key, schema] of Object.entries(schemas)) {
    const model = schema['x-modelschemas-model']
    const side = key.startsWith('input_')
      ? 'input'
      : key.startsWith('output_')
        ? 'output'
        : undefined
    if (typeof model !== 'string' || !side) continue
    models.set(model, { ...models.get(model), [side]: key })
  }
  if (models.size === 0) return undefined
  const ref = (key?: string) =>
    key ? { $ref: `#/components/schemas/${key}` } : {}
  const ids = [...models.keys()].sort()
  return {
    ...doc,
    components: {
      ...doc.components,
      schemas: {
        ...schemas,
        [name]: {
          type: 'object',
          additionalProperties: false,
          required: ids,
          properties: Object.fromEntries(
            ids.map((id) => [
              id,
              {
                type: 'object',
                additionalProperties: false,
                required: ['input', 'output'],
                properties: {
                  input: ref(models.get(id)?.input),
                  output: ref(models.get(id)?.output),
                },
              },
            ]),
          ),
        },
      },
    },
  }
}
