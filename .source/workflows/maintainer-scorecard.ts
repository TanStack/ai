// The maintainer scorecard. Ported from .github/workflows/maintainer-scorecard.yml.
// Every day it prints a to-do digest for the maintainers in the job log: SLA breaches,
// PRs that are ready to merge, the queue of each maintainer, new and stale items,
// and response times. It only reads from the forge.
// It does not post to Discord: a Discord webhook URL cannot be a CI secret, because
// the forge puts a secret only into a request header.
import { defineWorkflow, manual, schedule, setup } from '@tanstack-source/ci'

export default defineWorkflow('maintainer-scorecard', {
  // 21:00 UTC is about the start of the Australian workday.
  on: [schedule('0 21 * * *'), manual()],
}).job('scorecard', {
  timeoutMinutes: 15,
  // The only permission that lets a CI token read issues and pull requests (issues:read, pulls:read).
  // It also reads the assignees. The scorecard writes nothing.
  permissions: { issues: 'triage' },
  // setup.node() downloads Node from here when .nvmrc names another Node than the image.
  egress: ['nodejs.org'],
  steps: [
    // The scorecard imports only node: modules, so it needs no install.
    setup.node(),
    { name: 'Build scorecard', run: 'node scripts/maintainer/scorecard.ts' },
  ],
})
