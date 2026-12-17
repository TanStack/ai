# TanDive - SkyDive with TanStack AI

Give TanDive a task in the local web app or your terminal. Both use [the same agent](agent.ts) with Luna and Astra, native accessibility and a separate Playwright browser.

## Set up

Use Node 24 on your unlocked desktop. On macOS, install Xcode Command Line Tools and grant your terminal Accessibility and Screen Recording permissions. On Windows, the helper needs the .NET Framework 4.x C# compiler.

From the repository root, run the following commands.

```sh
pnpm install
pnpm --filter tandive... build
pnpm --filter tandive exec playwright-core install chromium
```

Set `OPENAI_API_KEY` in `examples/react/tandive/.env.local`. Model calls can cost money. Close sensitive windows. Screenshots, control names and static text can reach the model.

## Run your own commands

- **Web app**. Run `pnpm --filter tandive web`. Open the private link in the terminal. Never share it. Choose **Browser** or **Desktop**, enter a task and press **Run**. Select **Stop** to cancel.
- **Terminal**. Run `pnpm --filter tandive cli`. Type `/browser` or `/desktop` to switch targets. Type `/quit` to exit.

For a browser task, try “Open tanstack.com/ai and find the Computer Use guide.” Chromium opens with a separate profile. It keeps the page between commands.

For a desktop task, try “Open Calculator and calculate 128 times 37.” The task starts immediately. The model can use your real mouse, keyboard and signed-in accounts. Watch each task. Press **Ctrl+C** in the terminal to end the session. Check for partial changes before you retry.

## Try the fast routes

On macOS and Windows, TanDive reads the foreground controls before the first model request. It can fill up to eight blank fields together. It checks each edit locally. A visual task or a keyboard shortcut can still require screenshots.

Luna handles routine steps. A tool error or an unchanged screenshot sends the next turn to Astra. TanDive makes this choice locally. The desktop driver keeps native controls ready on macOS and Windows. On macOS 14 or later, it keeps a live screen stream during the command.

For a Mac draft, set `TANDIVE_SELF` to your exact assignee label and `TANDIVE_FOCUS_MS=2000` in `.env.local`. Restart TanDive. Open a blank Linear issue in Chrome tab 1 and a sample email with an empty **Reply draft** field in tab 2. Enter this command on Desktop and switch to tab 2.

> Turn this email into a Linear issue draft. Switch to tab 1, fill Issue title and Issue description with concise repro, impact and workaround. Choose Priority based on severity and set Assignee to me. Return to tab 2 and fill Reply draft with a short helpful answer. Leave both as drafts.

Luna streams the steps in one request. The Mac checks each edit. Astra can repair an incomplete plan once. An uncertain edit stops the task. Check both drafts before you retry. TanDive polls foreground controls locally between commands. Quit to stop polling.

Try `Menu: File > Export To > PDF; Show the settings and stop.` The native menu tool requires the exact path in your command. The model can still click and type.

For a desktop form, set `TANDIVE_FOCUS_MS=2000` in `.env.local` and restart. Enter `Fill the blank fields: Client = Northstar, Service = Design, Quantity = 4`. Switch to your form within two seconds. Use the exact labels from your form.

Luna streams a plan for up to eight blank fields. The local driver reads field values to check each change. TanDive reads the next step while it checks the current one. Astra can retry before the first action. Check the form yourself before submitting.

## Run the optional draft demo without a key

```sh
pnpm --filter tandive dev
```

1. Open [TanDive](http://localhost:3100).
2. Keep **Local** selected. Enter sample text and select **Run task**.
3. Select **Text checked** and **Save verified** to inspect the screenshots.

**Local** runs the approved `steps` without an API key or a model call. `controls` maps each name to a role. The runner checks the fill, then the app checks the saved text.

## Try a text adapter

**AI planner** sends the draft and control names to a streaming text model. To use your own model, return `{ adapter }` from [getPlanner](src/lib/planner.server.ts). Add `fallbackAdapter` for a second attempt before any action runs.

The included configuration uses OpenAI. To try it, set `OPENAI_API_KEY` in `examples/react/tandive/.env.local` and restart the app. Model calls can cost money.

## Check the result

The time on each frame starts at browser launch. A successful run shows three screenshots. The model call count includes the fallback attempt when the first model stops before acting.

Keep this example local. It launches a browser for each request and has no authentication or rate limits.

[Build TanDive step by step](../../../docs/tutorials/tandive.md)
