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
  // triage: labels, assignees and review requests on any issue or PR.
  // any: comments on issues too (the repro request), not only on PRs.
  // Both work only in a protected run, as the schedule run on main is.
  permissions: { issues: 'triage', comment: 'any' },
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
        // ctx.event uses GitHub event names: a manual start is `workflow_dispatch`.
        const dryRun =
          (ctx.event === 'manual' || ctx.event === 'workflow_dispatch') &&
          String(ctx.inputs.dry_run) === 'true'
        return ctx.sh`DRY_RUN=${dryRun ? '1' : ''} node scripts/maintainer/sweep.ts`
      },
    },
  ],
})
