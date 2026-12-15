<div align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="https://tanstack.com/api/readme/ai.png?theme=dark"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="https://tanstack.com/api/readme/ai.png"
    />
    <img
      src="https://tanstack.com/api/readme/ai.png"
      alt="TanStack AI"
      width="900"
    />
  </picture>
</div>

<br />

# @tanstack/ai-workflow

Run a TanStack AI agent as a durable TanStack Workflow step. Call
`agentStep(ctx, 'draft', agent, input)` from a workflow handler. Workflow stores
the result and reuses it on replay.

Read [Run an AI agent in a Workflow](https://tanstack.com/ai/latest/docs/advanced/workflow).
