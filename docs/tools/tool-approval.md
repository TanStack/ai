---
title: Tool Approval Flow
id: tool-approval-flow
order: 5
description: 'Make a tool wait for a yes from the user before it runs. Mark it with needsApproval, then show Approve and Deny buttons in your chat.'
keywords:
  - tanstack ai
  - tool approval
  - needsApproval
  - user consent
  - sensitive tools
  - approval flow
  - human-in-the-loop
---

Set `needsApproval: true` on a tool that sends email, pays, or deletes data. The tool runs after a person approves the call.

Add `needsApproval: true` to the tool. The run pauses before the tool runs. Your UI shows the call with Approve and Deny buttons. Then the run continues with the answer of the user.

## Add an approval

### 1. Mark the tool in a shared file

The server and the browser both import this definition:

```typescript
// tools/definitions.ts
import { toolDefinition } from '@tanstack/ai'
import { z } from 'zod'

export const sendEmailDef = toolDefinition({
  name: 'send_email',
  description: 'Send an email to a recipient',
  inputSchema: z.object({
    to: z.string(),
    subject: z.string(),
    body: z.string(),
  }),
  outputSchema: z.object({
    sent: z.boolean(),
  }),
  needsApproval: true,
})
```

### 2. Add the server function and forward the resume fields

The answer of the user arrives in a second request. Forward `parentRunId` and `resume`, so `chat()` can rebuild the paused call:

```typescript
// api/chat.ts
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
  toolDefinition,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { z } from 'zod'

// The same definition as tools/definitions.ts. In your app, import it from that file.
const sendEmailDef = toolDefinition({
  name: 'send_email',
  description: 'Send an email to a recipient',
  inputSchema: z.object({
    to: z.string(),
    subject: z.string(),
    body: z.string(),
  }),
  outputSchema: z.object({
    sent: z.boolean(),
  }),
  needsApproval: true,
})

const sendEmail = sendEmailDef.server(async ({ to, subject }) => {
  // This runs only after the user approves. Call your email service here.
  console.log(`Sending "${subject}" to ${to}`)
  return { sent: true }
})

export async function POST(request: Request) {
  const params = await chatParamsFromRequest(request)

  const stream = chat({
    adapter: openaiText('gpt-6.1-sol'),
    messages: params.messages,
    threadId: params.threadId,
    runId: params.runId,
    parentRunId: params.parentRunId,
    ...(params.resume ? { resume: params.resume } : {}),
    tools: [sendEmail],
  })

  return toServerSentEventsResponse(stream)
}
```

### 3. Show the approval in your chat

Pass the definition to `useChat`, so `toolName` and `originalArgs` are typed. Pending approvals come in `interrupts`:

```tsx
// app/chat.tsx
import { useState } from 'react'
import { useChat, fetchServerSentEvents } from '@tanstack/ai-react'
import { sendEmailDef } from '../tools/definitions'

export function Chat() {
  const [input, setInput] = useState('')
  const { messages, sendMessage, interrupts, resuming } = useChat({
    connection: fetchServerSentEvents('/api/chat'),
    threadId: 'support-chat',
    tools: [sendEmailDef],
  })

  return (
    <div>
      {messages.map((message) => (
        <div key={message.id}>
          {message.parts.map((part, index) =>
            part.type === 'text' ? <p key={index}>{part.content}</p> : null,
          )}
        </div>
      ))}

      {interrupts.map((interrupt) =>
        interrupt.kind === 'tool-approval' ? (
          <div key={interrupt.id}>
            <p>Send this email?</p>
            <pre>{JSON.stringify(interrupt.originalArgs, null, 2)}</pre>
            <button
              disabled={!interrupt.canResolve || resuming}
              onClick={() => interrupt.resolveInterrupt(true)}
            >
              Approve
            </button>
            <button
              disabled={!interrupt.canResolve || resuming}
              onClick={() => interrupt.resolveInterrupt(false)}
            >
              Deny
            </button>
          </div>
        ) : null,
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault()
          void sendMessage(input)
          setInput('')
        }}
      >
        <input value={input} onChange={(event) => setInput(event.target.value)} />
        <button type="submit">Send</button>
      </form>
    </div>
  )
}
```

- `canResolve` is `false` until the interrupt is ready.
- `resuming` is `true` while an answer is on its way to the server.

Disable the buttons on both.

### 4. Try it

Ask your chat "Email ada@example.com and say hello." The Approve and Deny buttons show the email.

- Click **Approve**. Your server logs the email, and the model confirms that it sent it.
- Click **Deny**. The tool does not run. The model gets a denied result and can tell the user.

## How it works

1. The model calls `send_email`.
2. `chat()` sees `needsApproval: true`. It does not run the tool. It ends the run with an interrupt.
3. `useChat` puts the pending call in `interrupts`.
4. The user clicks a button. `resolveInterrupt` sends the answer to the server in a new request.
5. `chat()` runs the tool if the user approved, or records a denied result. Then the model continues.

No database is necessary. The browser sends the full message history back with the answer, so a stateless route can rebuild the paused call.

For the full interrupt lifecycle, batch controls, generic interrupts, and recovery, see [Interrupts](../interrupts/overview) and [Tool Approval](../interrupts/tool-approval). To move from the 0.x approval APIs, see [Migrate to AG-UI interrupts](../interrupts/migration).

## Advanced

### Tool call states

A tool call that needs approval moves through these `ToolCallState` values on the `tool-call` part:

1. `awaiting-input`: the call started, with no arguments yet.
2. `input-streaming`: the arguments arrive.
3. `input-complete`: all arguments are in.
4. `approval-requested`: the call waits for the user.
5. `approval-responded`: the user approved or denied.

When the result comes in, the call part gets `output`, and a sibling `tool-result` part shows `complete` or `error`. See [Tool Architecture](./tool-architecture#call-states).

### Approve with a note, or deny with a reason

An `approvalSchema` gives each answer its own typed data:

```ts
import { toolDefinition } from '@tanstack/ai'
import { z } from 'zod'

const transferDefinition = toolDefinition({
  name: 'transfer',
  description: 'Transfer funds',
  needsApproval: true,
  inputSchema: z.object({
    amount: z.number().positive(),
    recipient: z.string(),
  }),
  approvalSchema: {
    approve: z.object({ note: z.string() }),
    reject: z.object({ reason: z.string() }),
  },
})
```

Put that data under `payload`. When the user approves, you can also replace the arguments in full with `editedArgs`. A rejection never takes edits:

```ts ignore
approval.resolveInterrupt(true, {
  editedArgs: { amount: 12, recipient: 'Ada' },
  payload: { note: 'Reviewed' },
})

approval.resolveInterrupt(false, {
  payload: { reason: 'Policy limit' },
})
```

`approvalSchema` needs `needsApproval: true`. Without it, `toolDefinition()` throws. If edited arguments do not fit `inputSchema`, the resume stops with an `invalid-edited-args` error.

### Deny or cancel

Deny and cancel are different:

- `resolveInterrupt(false, ...)` records a rejection. The rejection can carry the `reject` payload.
- `cancel()` takes no payload and does not use the `reject` schema.

```ts ignore
approval.cancel()
```

### Several approvals at once

- One pending approval submits as soon as it has a valid answer.
- Several pending approvals wait until all of them have valid answers. Then they submit together.
- To answer several in one step, call `resolveInterrupts(...)` on the hook.

See [Multiple Interrupts](../interrupts/multiple).

### Approval on a client tool

A client tool can also need approval. The approval interrupt is the same, so your UI does not change. After the user approves, the browser runs the `.client()` function:

```typescript
import { toolDefinition } from '@tanstack/ai'
import { z } from 'zod'
import { useChat, fetchServerSentEvents } from '@tanstack/ai-react'

const deleteLocalDataDef = toolDefinition({
  name: 'delete_local_data',
  description: 'Delete data from local storage',
  inputSchema: z.object({
    key: z.string(),
  }),
  outputSchema: z.object({
    deleted: z.boolean(),
  }),
  needsApproval: true,
})

// Runs only after the user approves
const deleteLocalData = deleteLocalDataDef.client((input) => {
  localStorage.removeItem(input.key)
  return { deleted: true }
})

const { messages, interrupts } = useChat({
  connection: fetchServerSentEvents('/api/chat'),
  threadId: 'support-chat',
  tools: [deleteLocalData],
})
```

### Approval on a server-only tool

Some tools exist only on the server, for example an [MCP tool with `needsApproval`](./mcp-advanced#limit-and-gate-tools). The browser has no definition for them, so their approval arrives as `kind: 'server-tool-approval'`:

```ts ignore
if (interrupt.kind === 'server-tool-approval') {
  // toolName is a string. originalArgs is unknown.
  // inputSchema is the tool's JSON Schema, when the server has one.
  console.log(interrupt.toolName, interrupt.originalArgs, interrupt.inputSchema)
  interrupt.resolveInterrupt(true)
}
```

- It has the same controls as `tool-approval`, and `resolveInterrupts(true)` approves it too.
- If the server tool has an `approvalSchema`, the approval arrives as a `generic` interrupt. See [Generic Interrupts](../interrupts/generic).

### Tell a denial from a failure

A denied or cancelled tool result has `state: 'error'` and the wire state `output-error`. To tell it apart from a real tool failure, read `outcome` on the `tool-result` part:

- `'denied'`: the user or a middleware policy denied the call.
- `'cancelled'`: the call was cancelled.
- No `outcome`: a normal tool failure.

```tsx ignore
const denied = message.parts.some(
  (part) => part.type === 'tool-result' && part.outcome === 'denied',
)
```

Use `outcome`, not the error text. When a result is saved as a `ModelMessage`, the outcome goes in `metadata.tanstack.toolResultOutcome`, and it comes back on the UI part. The AG-UI interrupt resume path also sends the outcome and keeps the error content.

### After a reload

With [chat persistence](../persistence/chat-persistence), a reload shows each answered approval as the live chat showed it, for a server tool and for a client tool. The stored tool row keeps the answer, and the reload puts it back on `part.approval`:

| What happened | `part.state` | `part.approval.approved` | `tool-result` part |
| --- | --- | --- | --- |
| The user approved, and the tool ran | `complete`, or `error` if the tool failed | `true` | The output of the tool |
| The user denied | `error` | `false` | `outcome: 'denied'` |
| The user cancelled | `error` | Not set | `outcome: 'cancelled'` |
| The user answered, and no result is stored yet | `approval-responded` | `true` or `false` | None |

A request can also carry the answer only in its messages, with no `resume` entry. `chat()` reads each of these as the answer of the user:

- A `tool-call` part in `approval-responded` state, with `approved: true` or `false`.
- A marked reply row, for example from a stored thread: an approval reply (`toolResultKind: 'approval'`), or a denial reply (`toolResultOutcome: 'denied'` with no error text).

An approved call then runs. A denied call gets the denied result, the same as for a `resume` entry.

On the server, add `withPersistence` and a `GET` to the route from step 2:

```diff
+ import { reconstructChat, withPersistence } from '@tanstack/ai-persistence'
+ import { persistence } from './persistence'

  const stream = chat({
    // ...the options from step 2
    tools: [sendEmail],
+   middleware: [withPersistence(persistence)],
  })

+ export function GET(request: Request): Promise<Response> {
+   return reconstructChat(persistence, request)
+ }
```

For `./persistence`, see [Chat Persistence](../persistence/chat-persistence#2-create-the-persistence-object).

On the client, load the thread with `persistence: true`, and read `part.approval`:

```tsx
// app/email-history.tsx
import { useChat, fetchServerSentEvents } from '@tanstack/ai-react'
import { sendEmailDef } from '../tools/definitions'

export function EmailHistory() {
  const { messages } = useChat({
    connection: fetchServerSentEvents('/api/chat'),
    threadId: 'support-chat',
    persistence: true,
    tools: [sendEmailDef],
  })

  return (
    <ul>
      {messages.flatMap((message) =>
        message.parts.map((part, index) => {
          if (
            part.type !== 'tool-call' ||
            part.name !== 'send_email' ||
            !part.approval
          ) {
            return null
          }
          const { approved } = part.approval
          let label = 'Waiting for an answer'
          if (approved === true) label = 'Approved'
          if (approved === false) label = 'Denied'
          if (approved === undefined && part.state === 'error') {
            label = 'Cancelled'
          }
          return <li key={`${message.id}-${index}`}>{label}</li>
        }),
      )}
    </ul>
  )
}
```

Approve one email and deny another. Then reload the page. Each call shows the same label as before the reload.

### Tips for approval prompts

- **Use approval for actions that you cannot undo.** Emails, payments, and deletes are good examples.
- **Show what will happen.** Show the arguments in a form that a person can read, not raw JSON.
- **Handle a denial.** Read `outcome` and show the user that nothing happened.
- **Think about time limits.** A user can leave an approval open for a long time.
