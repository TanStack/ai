# RFC 0001: Workflow-backed AI orchestration

- Status: Proposed
- Owners: TanStack AI and TanStack Workflow
- Target package: `@tanstack/ai-workflow`

TanStack Workflow can coordinate business processes that include AI agents,
external events, human approvals, and application code. For example, a
catalog process can draft a listing, obtain approval, and wait until the
catalog confirms publication.

Workflow owns the process, including step checkpoints, retries, waits, and
recovery. AI Core owns agent definitions, provider calls, tools, and AG-UI.
Harness owns durable AI sessions and recovery inside their model and tool loops.

## Bounded agent calls

Call `agentStep(ctx, stepId, agent, input, options)` inside a plain Workflow
handler. The helper runs a Core `DefinedAgent` with `runAgentStream`. It checks
input and output, forwards the step signal, and returns the result for
Workflow to checkpoint. The step ID identifies the operation across replays.
The same agent can run under several step IDs in one workflow.

A retry or recovery can repeat an unfinished agent call. Use idempotent side
effects and return JSON values. A cancelled or suspended agent fails the
step. Use `ctx.approve()` for human gates between agent calls.

## Event projection

`toAIStream` projects one Workflow invocation to AG-UI.
`createAIEventPublisher` adapts the Workflow live publish hook. Each agent
execution has its own subagent and attempt identity, even when recovery
restarts the attempt counter. Workflow approval and signal events use
namespaced custom events.

The runtime publish hook delivers events on a best-effort basis. A completed
step can survive a publisher failure. The application can persist events
with a delivery adapter when it needs reconnectable streaming. Workflow
checkpoint state remains authoritative.

## Long-running Harness jobs

A business process can need a job that keeps its agent transcript, waits for
tool approval, and recovers inside a model loop. Harness already provides
those guarantees for its sessions. A future integration needs a durable
correlation key so a recovering Workflow can attach to the same Harness job.
The contract needs to define completion, cancellation, and identity across
the two runtimes.

The first release covers bounded agent steps. Cross-runtime jobs, child
workflow primitives, and a dedicated workflow client need their own use
cases and contracts.
