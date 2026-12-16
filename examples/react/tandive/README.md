# TanDive - SkyDive with TanStack AI

Run a two-step computer task from React. TanDive fills an editor, checks the text and saves a draft. The temporary Chromium page has no publish button. When the run ends, the page closes and the draft disappears.

## Run locally

From the repository root, install the workspace dependencies and build the packages.

```sh
pnpm install
pnpm nx run-many -t build -p @tanstack/ai-computer-use @tanstack/ai-computer-playwright @tanstack/ai-openai @tanstack/ai-react
pnpm --filter tandive exec playwright-core install chromium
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
