// The maintainer sweep. Ported from .github/workflows/maintainer-sweep.yml.
// Every 3 hours it assigns open PRs and issues to maintainers, posts a one-time
// ack and pre-review checklist, and updates the waiting-on labels.
// It only calls the REST API of the forge. It never runs the code of a PR.
import { defineWorkflow, manual, schedule, setup } from '@tanstack-source/ci'

export default defineWorkflow('maintainer-sweep', {
  on: [
    schedule('17 */3 * * *'),
    manual({
      inputs: {
        dry_run: {
          type: 'boolean',
          description: 'Print planned actions without executing them',
          default: true,
        },
      },
    }),
  ],
}).job('sweep', {
  timeoutMinutes: 15,
  // The run token can comment and label, but it cannot assign people or request
  // reviews yet: those writes get 403, and the sweep skips them with a warning.
  // When Source ships a CI permission for them, add it here.
  permissions: { issues: 'write', comment: 'any-pr' },
  // setup.node() downloads Node from here when .nvmrc names another Node than the image.
  egress: ['nodejs.org'],
  steps: [
    // The sweep imports only node: modules, so it needs no install.
    setup.node(),
    {
      name: 'Run sweep',
      do: (ctx) => {
        // Only a manual run can be a dry run. A schedule run always writes.
        // String() takes a boolean or the text 'true', so a dry run never writes by mistake.
        const dryRun =
          ctx.event === 'manual' && String(ctx.inputs.dry_run) === 'true'
        return ctx.sh`DRY_RUN=${dryRun ? '1' : ''} node scripts/maintainer/sweep.ts`
      },
    },
  ],
})
