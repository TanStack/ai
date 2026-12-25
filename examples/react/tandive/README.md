# TanDive - SkyDive with TanStack AI

A chat with your own computer plugged in. Type a task, and the model does it on your Mac or Windows desktop.

## Run it

1. From the repo root, run `pnpm install`.
2. On macOS, give **Accessibility** and **Screen Recording** access in System Settings to the app that runs the server: your terminal, or the tool that starts your shell. On Windows, make sure that the .NET Framework 4.x is installed.
3. Copy `.env.example` to `.env.local`, then set `OPENAI_API_KEY`. Model calls cost money.
4. Run `pnpm --filter tandive dev`.
5. Open http://localhost:3100 and send "Open Calculator and calculate 128 times 37."

Calculator opens and shows 4736.

The server route is `src/routes/api.chat.ts`. The chat UI is `src/routes/index.tsx`.

CAUTION: TanDive uses your real mouse, keyboard and signed-in apps. Watch each task. Control names, visible text and screenshots go to the model. Run this app only on your own machine.

[Build TanDive step by step](../../../docs/tutorials/tandive.md)
