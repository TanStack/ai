import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import { createFileRoute } from '@tanstack/react-router'
import { bootstrapWorkspace, defineWorkspace } from '@tanstack/ai-sandbox'
import { localProcessSandbox } from '@tanstack/ai-sandbox-local-process'

/**
 * Workspace setup with an exported variable that parallel steps read. Body:
 * `{ root }`, a folder in the temp folder that the test made. The answer is
 * what each parallel step saw.
 *
 * Parallel steps get the env of the setup shell from its `export -p`, and the
 * format of that output depends on what `sh` is (dash on Debian and Ubuntu).
 */

/**
 * A space, a single quote, double quotes and a dollar sign. No new line: bash
 * 5.2 prints such a value as `$'...'`, which the parser doesn't read.
 */
export const VALUE = 'it\'s "a" $value'

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export const Route = createFileRoute('/api/sandbox-setup-env')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body: unknown = await request.json()
        const rootField =
          typeof body === 'object' && body !== null && 'root' in body
            ? body.root
            : undefined
        const root = typeof rootField === 'string' ? resolve(rootField) : ''
        if (!root.startsWith(resolve(tmpdir()) + sep)) {
          return new Response('root must be in the temp folder', {
            status: 400,
          })
        }
        const sandbox = await localProcessSandbox({ dir: root }).create({})
        try {
          await bootstrapWorkspace(
            sandbox,
            defineWorkspace({
              source: { type: 'none' },
              setup: ({ serial, parallel }) => {
                serial(`export SETUP_VALUE=${shellQuote(VALUE)}`)
                parallel([
                  'printf %s "$SETUP_VALUE" > first.txt',
                  'printf %s "$SETUP_VALUE" > second.txt',
                ])
              },
            }),
          )
          return Response.json({
            first: await sandbox.fs.read('/workspace/first.txt'),
            second: await sandbox.fs.read('/workspace/second.txt'),
          })
        } finally {
          await sandbox.destroy()
        }
      },
    },
  },
})
