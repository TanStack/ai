---
title: TanDive - SkyDive with TanStack AI
id: tandive
description: "Build an open source SkyDive alternative. Plug your own computer into a React chat with localComputer, then tell the model what to do on your Mac or Windows desktop."
keywords:
  - TanDive
  - SkyDive
  - skydive oss
  - skydive free
  - open source skydive alternative
  - computer use agent
  - TanStack AI
  - desktop automation
  - localComputer
  - accessibility
---

Pass `localComputer()` to `createComputerUse()`, then give its tools to `chat()`. Your chat can now use your own desktop. Type **"Open Calculator and calculate 128 times 37."** and watch the model do it.

You want an agent that works in the apps you already use, without a script for each app. TanDive is a normal chat with your computer plugged in. The model reads the buttons and fields of the front window. It plans the task in one fast request, then checks each edit. It takes a screenshot only when the controls are not enough.

Use React, TanStack Start, OpenAI and macOS or Windows. It takes about 10 minutes.

> [!WARNING]
> TanDive uses your real mouse, keyboard and signed-in apps. Watch each task. Close windows with private data before you start. Control names, visible text and screenshots go to the model.

## 1. Create a Start app

```bash
npx @tanstack/cli@latest create
```

Pick React. Then install the packages:

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai @tanstack/ai-react @tanstack/ai-openai @tanstack/ai-computer-use @tanstack/ai-computer-local @jitsi/robotjs

<!-- ::end:tabs -->

Give your computer permission to be controlled:

- **macOS.** Install the Xcode Command Line Tools. In System Settings, give **Accessibility** and **Screen Recording** access to the app that runs the server. That app is your terminal, or the tool that starts your shell, such as a terminal multiplexer. Without Accessibility, the model sees the screen but its clicks and keys do nothing.
- **Windows.** Make sure that the .NET Framework 4.x is installed. The first request compiles a small helper with it.

Set `OPENAI_API_KEY` in `.env.local`. Keep this file out of source control.

```bash
OPENAI_API_KEY=your-key-here
```

## Client and server

The **server** owns your computer. It runs each action that the model asks for.

The **client** is a chat. It sends your task and shows the reply.

## 2. Plug in your computer

Create `src/routes/api.chat.ts`, next to `index.tsx`. Start maps that file name to the `/api/chat` path.

```typescript ignore
import { createFileRoute } from '@tanstack/react-router'
import {
  chat,
  chatParamsFromRequest,
  maxIterations,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { localComputer } from '@tanstack/ai-computer-local'

// One computer for the whole server: your real mouse, keyboard and screen.
const computerUse = createComputerUse({
  driver: localComputer(),
  // Plan the whole task from the front window's buttons, fields and text in
  // one fast request. Fall back to screenshots only when they are not enough.
  execution: {
    strategy: 'predictive',
    planner: openaiText('gpt-6-luna'),
    fallback: openaiText('gpt-6.3-astra'),
  },
})

export async function POST({ request }: { request: Request }) {
  // This route moves your mouse. Accept requests only from this page on
  // your own machine. A website can point its own domain name at localhost.
  const url = new URL(request.url)
  if (
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    request.headers.get('origin') !== url.origin
  ) {
    return new Response('Forbidden', { status: 403 })
  }

  const params = await chatParamsFromRequest(request)
  const stream = chat({
    adapter: openaiText('gpt-6.3-astra'),
    messages: params.messages,
    threadId: params.threadId,
    runId: params.runId,
    ...(params.parentRunId ? { parentRunId: params.parentRunId } : {}),
    ...(params.resume ? { resume: params.resume } : {}),
    tools: computerUse.tools,
    middleware: [computerUse.middleware],
    interrupts: [computerUse.interrupt],
    agentLoopStrategy: maxIterations(20),
  })
  return toServerSentEventsResponse(stream)
}

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST,
    },
  },
})
```

- `localComputer()` is the machine that runs the server. It reads the buttons, fields and text of the front window, so the model can act without a screenshot.
- `execution` sends your message and the controls to `gpt-6-luna`. It plans the steps in one request. The driver checks each edit on your machine. If the plan is incomplete, `gpt-6.3-astra` can repair it once.
- If the controls are not enough, `chat()` uses the screen tools. `gpt-6.3-astra` reads screenshots, then clicks and types.
- `middleware` and `interrupts` pause an action when OpenAI sends a [safety check](../computer-use/safety-checks).
- The `origin` check stops other websites in your browser from sending tasks to this route. The host name check refuses a website that points its own domain name at your computer.

## 3. Chat with it

Replace `src/routes/index.tsx` with this page. It sends your task, shows the reply and asks you to approve a risky action.

```tsx ignore
import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import { computerSafetyCheck } from '@tanstack/ai-computer-use'

function ChatPage() {
  const [input, setInput] = useState('')
  const { messages, sendMessage, isLoading, stop, interrupts } = useChat({
    connection: fetchServerSentEvents('/api/chat'),
    threadId: 'tandive',
    interrupts: [computerSafetyCheck],
  })

  return (
    <main>
      {messages.map((message) =>
        message.parts.map((part, index) =>
          part.type === 'text' && part.content ? (
            <p key={`${message.id}-${index}`}>{part.content}</p>
          ) : null,
        ),
      )}
      {interrupts.map((interrupt) => {
        if (interrupt.kind !== 'generic') return null
        if (!('definitionId' in interrupt)) return null
        if (interrupt.definitionId !== computerSafetyCheck.id) return null
        return (
          <div key={interrupt.id}>
            <p>Approve this computer action?</p>
            <button onClick={() => interrupt.resolveInterrupt({ approved: true })}>
              Approve
            </button>
            <button onClick={() => interrupt.resolveInterrupt({ approved: false })}>
              Decline
            </button>
          </div>
        )
      })}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!input.trim()) return
          sendMessage(input.trim())
          setInput('')
        }}
      >
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Tell TanDive what to do on your computer..."
          disabled={isLoading}
        />
        {isLoading ? (
          <button type="button" onClick={stop}>
            Stop
          </button>
        ) : (
          <button type="submit">Send</button>
        )}
      </form>
    </main>
  )
}

export const Route = createFileRoute('/')({
  component: ChatPage,
})
```

- `useChat` sends each task to `/api/chat` and streams the reply.
- `interrupts` shows an approval card when OpenAI marks an action as risky. If you decline, the action does not run.
- **Stop** cancels the task. Check the screen for partial changes before you try again.

To show each screenshot in the chat, see [Show the screenshots](./computer-use#3-show-the-screenshots).

## 4. Give it a task

1. Run `npm run dev` and open the app.
2. Send **"Open Calculator and calculate 128 times 37."**
3. Calculator opens and shows **4736**. The model says the answer in the chat.

Keep the app in view while the model works. If you switch to another window or desktop, the next action does not run. The model looks at the screen again, then continues.

Name the app in your task. The page that you type in is the front window, so the model must know where to go. Try these next:

- "Open TextEdit and write a packing list for a weekend in Sarajevo. Leave it unsaved."
- "In Chrome, fill Title and Description with a short bug report about a broken login. Do not submit."

To let "me" choose your account in a picker, such as an assignee menu, add `self: 'you@example.com'` to `execution`. Use the exact label from the picker. Without it, the planner skips that picker and says so.

A form with named fields is the fast case: one planner request, no screenshots. An app that draws its own controls, such as a spreadsheet grid, needs screenshots and several model calls.

<!-- ::client-example library=ai framework=react slug=tandive -->

[Open the complete TanDive example on GitHub](https://github.com/TanStack/ai/tree/main/examples/react/tandive)
