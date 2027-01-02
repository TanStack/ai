# TanStack AI E2E Tests

End-to-end tests for TanStack AI using Playwright and [aimock](https://github.com/CopilotKit/aimock) for deterministic LLM mocking.

**Architecture:** Playwright drives a TanStack Start app (`testing/e2e/`) which routes requests through provider adapters pointing at aimock. Fixtures define mock responses. No real API keys needed. All scenarios (including tool execution flows) use aimock fixtures. Tests run in parallel with per-test `X-Test-Id` isolation.

**Providers tested in CI:** openai, anthropic, gemini, vertex, vertex-grok, vertex-mistral, ollama, groq, grok, openrouter, openrouter-responses, vercel-gateway, vercel-gateway-responses, lovable, lovable-responses, bedrock, bedrock-responses, bedrock-converse, openai-compatible, openai-compatible-legacy, mistral, byteplus, elevenlabs, llmgateway, cloudflare, neon, neon-anthropic, neon-responses, zai

**Local `pnpm test:e2e`** runs openai, anthropic, and gemini. If none of those providers support a feature, the feature still runs on the providers that do. An explicit `E2E_PROVIDERS` list runs only those providers. Use `E2E_PROVIDERS=*` for the full matrix, or `E2E_PROVIDERS=grok` (comma-separated) to pick providers. Playwright does not retry or record video locally; CI retries twice and keeps the video of a failed test.

> **Claude Code (`@tanstack/ai-claude-code`) is excluded from the standard matrix.** It's a harness adapter that spawns the Claude Code runtime as a subprocess, so aimock's per-test `X-Test-Id` header isolation can't be injected into its requests. It's covered by unit tests in the package plus a gated live smoke test in `tests/claude-code.spec.ts` — run it with `CLAUDE_CODE_E2E=1` and an `ANTHROPIC_API_KEY` (or a local `claude login`).

## Measure computer use

Run `bench:computer` to time five tasks in Chromium:

- `form`: type a name, then click Save.
- `reveal` and `slow-choice`: click Start, then the green button. The button appears after 180 or 700 ms and changes sides between trials.
- `no-change`: the first click changes nothing on screen.
- `animated`: the `reveal` task with a spinner that never stops.

1. From the repo root, build the packages.

   ```sh
   pnpm nx run-many -t build --projects=@tanstack/ai-computer-playwright,@tanstack/ai-computer-use,@tanstack/ai-computer-local,@tanstack/ai-openai,@tanstack/ai-anthropic
   ```

2. Save four trials per task with the default 250 ms screenshot delay.

   ```sh
   pnpm --filter @tanstack/ai-e2e bench:computer --out before.json
   ```

3. If you edit a package, repeat step 1. Run the comparison on the same machine.

   ```sh
   pnpm --filter @tanstack/ai-e2e bench:computer --compare before.json --out after.json
   ```

Paths start in `testing/e2e`. Keep reports out of Git. Add `--headed` to watch, `--runs 10` for more trials, or `--delay 100` to try a shorter wait. Add `--wait adaptive` to capture until the page changes and holds still for `--quiet` ms (150), up to `--max-wait` ms (1500).

The default run uses a scripted OpenAI response for each turn. It reads the green button from the latest screenshot. Use `--model-ms 200` to simulate a delay per turn.

The default script sends one action per turn. Use `--plan` to group the form actions in one turn:

- `--plan actions` sends one OpenAI `actions` array.
- `--plan calls` sends separate Anthropic computer toolset calls.

The click on Start stays alone, because the script cannot predict when the buttons appear. The next turn reads a new screenshot. These are scripted predictions, not model behavior, so `--plan` works only without `--live`. `actions` counts the actions in each task. `predicted` counts the actions that ran with no new screenshot before them.

Add `--fast` to pass a local double of a fast vision model as the `actionResolver` of `createComputerUse`. It reads only the screenshots and the prompt. It takes the first screenshot, clicks a single green button after a new frame agrees, and waits while no button shows. It gives every other turn to the scripted model. `--fast-ms 30` sets its simulated delay. The tables show the calls of each path. The second table is an estimate with the same turns as the run, not a measurement. Compare runs at each model delay to measure the saved time. The new screenshot of the resolver counts in `captureMs` and `nonToolMs`, not in `toolMs`.

**Live runs cost money.** With `OPENAI_API_KEY` set, `--live` sends the task and screenshots to OpenAI. The page stays offline in both modes.

The table shows medians for successful trials. `reactionMs` starts when the page adds the buttons and ends at the click. `toolMs` is the time that at least one tool runs, with the screenshot delay and capture time. `nonToolMs` includes the model and chat loop. A failed task sets a nonzero exit code. If both runs pass every trial for a task, a negative `deltaMs` shows how much time you saved.

### Find controls by accessible name

Run `--suite controls` to test a button, a link and a checkbox. The controls change position between trials. The local script replays known coordinates to simulate a model call. The accessibility resolver gets only the instruction and the page.

1. Record the baseline.
2. Add `--accessibility` to look up the name and role in Chromium. The resolver checks the target again before the click.

```sh
pnpm --filter @tanstack/ai-e2e bench:computer --suite controls --runs 2 --model-ms 200 --out controls.json
pnpm --filter @tanstack/ai-e2e bench:computer --suite controls --runs 2 --model-ms 200 --accessibility --compare controls.json
```

For a paid comparison, replace `--model-ms 200` in both commands with `--live --model gpt-6.1-terra --reasoning low`. Set `OPENAI_API_KEY` first.

- `axHits` counts successful trials with a local match. `axMs` measures the first lookup.
- `reactionMs` includes the second check. It starts when the page shows the controls.
- In `--mode realtime`, `--accessibility` pauses background capture during inference. The driver still checks inputs and watches for requested changes.

On the original tasks, add `--accessibility` to `--vision --chain --mode realtime` to find Start locally. Luna still selects the green button.

Both native checks need a Mac with Accessibility permission and the Xcode Command Line Tools. Build the packages from the repo root before you run either check.

```sh
pnpm --filter @tanstack/ai-computer-local... build
```

Run the AppKit check in its own window.

```sh
node testing/e2e/tests/computer-bench/mac.check.ts
```

The check opens its own test window. It measures the first lookup and nine warm lookups without moving the mouse. It also checks scaling and rejects duplicate, missing and disabled buttons. The second part brings the test window to the front. It times a plan that focuses and fills a field and selects a checkbox. It checks that the session hides a password and refuses to overwrite an external edit.

The test window counts presses on Save. The first press succeeds. The test then changes the draft during approval and checks that Save receives no second press.

To test native text input in a separate Chromium window, run the following command. The check verifies input events for multiline text and a single newline. It checks that the driver skips partial selections and rich text editors, stops after a focus change and makes one attempt when the page resets the field.

```sh
node testing/e2e/tests/computer-bench/mac-chromium.check.ts
```

### Check Windows controls in Chrome

On Windows, install Google Chrome and use the .NET Framework 4.x C# compiler. After the package build above, run this manual check from the repo root.

```sh
node testing/e2e/tests/computer-bench/windows-chrome.check.ts
```

The check opens a local form in a separate Chrome window with a temporary profile. Keep that window in front on the main display. The check uses Windows UI Automation without Playwright.

### Check keyboard focus in Excel on Windows

From the repo root, run the simulation first. It covers 11 unsafe cases and one successful sequence without opening Excel or sending keystrokes.

```powershell
powershell.exe -NoProfile -File testing/e2e/tests/computer-bench/windows-excel.check.ps1
```

For the live check, use desktop Microsoft Excel and the Node version in `.nvmrc`. Build the local driver with `pnpm --filter @tanstack/ai-computer-local... build`.

**Leave the keyboard and mouse idle during the live check.** The driver sends keystrokes to the active window. Focus can change between a check and a keystroke.

The script checks the selected cell only before it starts to edit that cell. It checks the window and editor before and after each keystroke. If it detects a target change, it stops.

```powershell
powershell.exe -NoProfile -File testing/e2e/tests/computer-bench/windows-excel.check.ps1 -Live
```

Excel automation selects cells in a new blank workbook. It does not use existing workbooks. The driver types three fixed sample rows. If the amounts match, the script closes the workbook without saving. If closing the workbook risks data loss, the script leaves it open.

### Compare the WebSocket and screen capture

Run these commands from the repo root. Each model turn takes an extra 200 ms. The scripted model runs locally.

```sh
pnpm --filter @tanstack/ai-e2e bench:computer --model-ms 200 --out baseline.json
pnpm --filter @tanstack/ai-e2e bench:computer --model-ms 200 --mode socket --compare baseline.json
pnpm --filter @tanstack/ai-e2e bench:computer --model-ms 200 --mode socket --delay 0 --compare baseline.json
pnpm --filter @tanstack/ai-e2e bench:computer --model-ms 200 --mode realtime --compare baseline.json --out realtime.json
```

1. `baseline` uses the fetch adapter and a 250 ms wait.
2. `socket` keeps one Responses WebSocket open per task. Each new turn sends the previous response ID, new computer outputs and any actions taken by the resolver.
3. `socket --delay 0` removes the wait. The model can request the same screen several times.
4. `realtime` uses the socket and captures the screen throughout each task. It sends a frame at the next tool result. It waits up to 100 ms after an input and one second for an explicit wait or screenshot.
5. `stream` receives PNG frames as Chromium paints the page. It keeps the latest frame during model calls. The driver still takes a fresh screenshot before input.

Press Ctrl+C to stop. In `realtime`, the driver checks a fresh screenshot before each input. For a single click, it ignores a change smaller than 49 by 49 pixels away from the target. A change near the target stops the trial. Other inputs require an unchanged frame. The benchmark writes the report and exits with a nonzero status if a trial fails.

Compare `shots` (local captures) with `frames` (screenshots requested by the tool or resolver). In `realtime`, capture time overlaps model time. The JSON report includes the request size in bytes and the size with full history.

### Compare live tasks on one connection

**Both commands cost money.** Set `OPENAI_API_KEY` first. Each command runs four trials of each task.

```sh
pnpm --filter @tanstack/ai-e2e bench:computer --live --model gpt-6.1-terra --reasoning low --vision --chain --accessibility --mode realtime --runs 4 --out before.json
pnpm --filter @tanstack/ai-e2e bench:computer --live --model gpt-6.1-terra --reasoning low --vision --chain --accessibility --mode stream --runs 4 --compare before.json --out after.json
```

In `stream` mode, live tasks reuse one Responses WebSocket. Each task starts with a new page and an empty model history. The scripted tests use a separate local server per task.

- `connectMs` is zero for a task that reuses the connection.
- `streamed` counts incoming frames. `shots` counts separate screenshot requests.
- Compare `passed` first. Then compare `medianMs` for the full task and `reactionMs` for the target click.

### Test two clicks before model review

Run a local test first. Add `--chain` to let the resolver click Start, observe the next frame and select the green button. The model checks the result after at most two actions or four turns.

```sh
pnpm --filter @tanstack/ai-e2e bench:computer --mode realtime --fast --chain --plan actions --model-ms 200
```

**Both `--vision` and `--live` cost money.** Set `OPENAI_API_KEY` before you use either flag. Only the built-in Chromium tasks run in this benchmark.

1. Use `--vision` to send screenshots of candidate buttons to OpenAI Decisions. The fallback model stays local.
2. Add `--live` to use a real fallback model. Omit `--model-ms` and `--plan` for a live model.

```sh
pnpm --filter @tanstack/ai-e2e bench:computer --mode realtime --vision --chain --runs 2 --model-ms 200 --out vision.json
pnpm --filter @tanstack/ai-e2e bench:computer --mode realtime --vision --chain --live --model gpt-6.1-terra --reasoning low --runs 1 --wait-for-change --out live.json
```

Luna chooses Start, left, right or unsure. A local check compares the choice with the button colors and positions in a fresh screenshot. The resolver gives the turn back on a mismatch, an error or a timeout. Only the green-button tasks use vision. The color check is specific to these tasks.

Check `visionCalls`, `visionMs` and `visionErrors` for API use. `fastCalls` counts turns that the simulated resolver handles with `--fast`. The break-even estimate uses only its attempts. Accessibility matches count toward `axHits`. The JSON report includes each choice and the reason for each handoff.

### Time live computer calls

**Live runs cost money.** Set `OPENAI_API_KEY` in your shell. Run one trial per task.

```sh
pnpm --filter @tanstack/ai-e2e bench:computer --live --runs 1 --mode realtime --model gpt-6.3-astra --reasoning low --out live.json
```

The benchmark also accepts `gpt-6.1-terra` and `gpt-6-luna`. Both accept `--reasoning off`. Each live task allows eight turns and up to 1,024 output tokens per turn.

Add `--wait-for-change` to try a shorter wait in `realtime`. A single wait requests the next changed frame. After a click and a final wait, the benchmark looks for a change after the first frame of click feedback. Both waits have a one-second limit. A wait between actions keeps its full duration.

In the WebSocket modes, `connectMs` measures the handshake. The report times each turn from the send call. `firstEventMs` includes acknowledgments. `computerCallMs` measures the first complete computer call. `completedMs` measures the full response.

Use `clickMs` to compare turns that include clicks. This time includes network and provider delays. Use `reactionMs` to see how long the page actually waited for the click.

## What's tested

### Provider-coverage tests

Each test iterates over supported providers using `providersFor('feature')`:

| Feature                  | Providers | Spec file                                |
| ------------------------ | --------- | ---------------------------------------- |
| chat                     | 7         | `tests/chat.spec.ts`                     |
| one-shot-text            | 7         | `tests/one-shot-text.spec.ts`            |
| multi-turn               | 7         | `tests/multi-turn.spec.ts`               |
| structured-output        | 7         | `tests/structured-output.spec.ts`        |
| structured-output-stream | 4         | `tests/structured-output-stream.spec.ts` |
| tool-calling             | 7         | `tests/tool-calling.spec.ts`             |
| parallel-tool-calls      | 6         | `tests/parallel-tool-calls.spec.ts`      |
| tool-approval            | 6         | `tests/tool-approval.spec.ts`            |
| text-tool-text           | 6         | `tests/text-tool-text.spec.ts`           |
| agentic-structured       | 7         | `tests/agentic-structured.spec.ts`       |
| reasoning                | 8         | `tests/reasoning.spec.ts`                |
| multimodal-image         | 5         | `tests/multimodal-image.spec.ts`         |
| multimodal-document      | 1         | `tests/multimodal-document.spec.ts`      |
| multimodal-structured    | 5         | `tests/multimodal-structured.spec.ts`    |
| summarize                | 6         | `tests/summarize.spec.ts`                |
| summarize-stream         | 6         | `tests/summarize-stream.spec.ts`         |
| image-gen                | 7         | `tests/image-gen.spec.ts`                |
| image-to-image           | 1         | `tests/image-to-image.spec.ts`           |
| image-to-video           | 1         | `tests/image-to-video.spec.ts`           |
| tts                      | 3         | `tests/tts.spec.ts`                      |
| transcription            | 3         | `tests/transcription.spec.ts`            |
| audio-gen                | 1         | `tests/audio-gen.spec.ts`                |
| video-understanding      | 1         | `tests/video-understanding.spec.ts`      |

### Tools-test page

Deterministic scenarios covering tool execution flows:

| Spec file                                         | Tests | What it covers                                           |
| ------------------------------------------------- | ----- | -------------------------------------------------------- |
| `tests/tools-test/chat-flow.spec.ts`              | 5     | Text-only, server tool, client tool, tool call structure |
| `tests/tools-test/approval-flow.spec.ts`          | 6     | Approve, deny, sequential, parallel, mixed flows         |
| `tests/tools-test/client-tool.spec.ts`            | 5     | Single, sequential, parallel, triple, server+client      |
| `tests/tools-test/race-conditions.spec.ts`        | 8     | No blocking, no deadlocks, timing, mixed flows           |
| `tests/tools-test/server-client-sequence.spec.ts` | 5     | Server→client, parallel server, ordering                 |

### Interrupt playground

Deterministic coverage of every AG-UI interrupt shape, ported from the
`ts-react-chat` wildlife example (route `/interrupts-test`, scenarios in
`src/lib/interrupt-scenario-tools.ts`). Each scenario isolates one interrupt
behavior — server/client × boolean, shared payload, branch payload, edited
args, plus a generic (non-tool) interrupt and batch sets — and is exercised
across allow / deny / cancel via both per-item (`interrupt.resolveInterrupt` /
`interrupt.cancel`) and root batch (`resolveInterrupts` / `cancelInterrupts`)
resolution.

| Spec file                                | Tests | What it covers                                                         |
| ---------------------------------------- | ----- | ---------------------------------------------------------------------- |
| `tests/interrupts-test/per-item.spec.ts` | 24    | Approve / deny / cancel each single scenario via the bound interrupt   |
| `tests/interrupts-test/generic.spec.ts`  | 2     | Generic interrupt resolve-with-payload and cancel                      |
| `tests/interrupts-test/batch.spec.ts`    | 5     | Root approve-all / deny-all / cancel-all, per-item, and mixed resolver |

Notes:

- Server tool results are **not** surfaced to the client as message parts, so
  server execution is asserted via the `approval-responded` state; server
  edited-args are verified through a `emitCustomEvent` echo.
- A shared `approvalSchema` requires a payload on the **deny** decision too, so
  those scenarios carry a `denyPayload`.

### Advanced feature tests

| Spec file                      | What it covers                                            |
| ------------------------------ | --------------------------------------------------------- |
| `tests/abort.spec.ts`          | Stop button cancels in-flight generation                  |
| `tests/lazy-tools.spec.ts`     | `__lazy__tool__discovery__` discovers and uses lazy tools |
| `tests/custom-events.spec.ts`  | Server tool `emitCustomEvent` received by client          |
| `tests/middleware.spec.ts`     | `onChunk` transform, `onBeforeToolCall` skip              |
| `tests/error-handling.spec.ts` | Server RUN_ERROR, aimock error fixture                    |
| `tests/tool-error.spec.ts`     | Tool throws error, agentic loop continues                 |
| `tests/activity.spec.ts`       | AG-UI activity snapshot, send filter, reconstruct hydrate |

### Durable / detachable run tests

| Spec file                              | What it covers                                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/delivery-durability.spec.ts`    | Transport layer: offset-tagged log, `Last-Event-ID` reconnect, second-tab join, SSE + NDJSON                                                                |
| `tests/persistence-durability.spec.ts` | Client layer: a browser refresh restores the conversation and any pending interrupt                                                                         |
| `tests/join-run-client-tool.spec.ts`   | Mid-run reload: `joinRun` replay that ends on a client tool drains the continuation (issue #1058); a replay that starts with reasoning keeps its answer     |
| `tests/use-chat-hidden-view.spec.ts`   | Client layer: a chat that `<Activity>` hides mid-reply loads the thread and joins the run when it shows again                                               |
| `tests/sandbox-durability.spec.ts`     | Sandbox instances: a second run resumes the persisted sandbox                                                                                               |
| `tests/durable-takeover.spec.ts`       | Takeover with log alignment, detach-on-disconnect, out-of-band cancel in both bands, cancel-vs-disconnect divergence, and the superseded-driver epoch fence |

`durable-takeover.spec.ts` drives `/api/durable-takeover`, a provider-free harness
whose fake agent journal advances only on an explicit `?action=tick`, so every
disconnect happens at a known point in the stream. Two things to know before
extending it:

- **The disconnect is injected server-side** (`?action=drop`, a plain abort with
  no reason) — a genuine precondition, not a workaround. A client `fetch` abort
  does not propagate to the server through this app's dev server, so a test
  cannot otherwise produce a mid-stream socket close the run observes; the spec
  documents this in the `SseStream` comments (around lines 141-146).
- **`?action=seed` is also used, and is still legitimate**: it lets a test reach
  the cross-host takeover case — attaching from a process that never held the
  original connection — which a single test process cannot otherwise produce.
  A detached run's log now stays open for takeover: `RunDetachedCapability` and
  `packages/ai/src/delivery-detach.ts` carry the run's detach verdict to the
  sink, which skips both the synthetic `RUN_ERROR` and `durability.close()` for
  an unrequested disconnect on a detachable run. That path is pinned by
  `'a real disconnect, then an attach, continues the stream'` — a normal
  passing test, not a `test.fail()` case.

## What to add for your change

E2E coverage is mandatory for every feature, bug fix, or behavior change (see the root `CLAUDE.md`). Mirror of that table, kept in sync here:

| Change type                             | What E2E test to add                                                                                                                                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New provider adapter                    | Add provider to `feature-support.ts` + `test-matrix.ts`. Existing feature tests auto-run.                                                                                                                  |
| New feature (e.g., new generation type) | Add feature to types, feature config, support matrix. Create fixture + spec file.                                                                                                                          |
| Bug fix in chat/streaming               | Add a test case to `chat.spec.ts` or `tools-test/` that reproduces the bug.                                                                                                                                |
| Tool system change                      | Add scenario to `tools-test-scenarios.ts` + test in `tools-test/` specs.                                                                                                                                   |
| Middleware change                       | Add test to `middleware.spec.ts` with appropriate scenario.                                                                                                                                                |
| Client-side change (useChat, etc.)      | Add test covering the observable behavior change.                                                                                                                                                          |
| joinRun + client-tool continuation      | Add a spec that reloads mid-run, tails with `joinRun`, and asserts the client-tool result POSTs after replay (see `tests/join-run-client-tool.spec.ts`).                                                   |
| Durable/detachable run + takeover       | Add a spec that disconnects mid-stream, reconnects with the same `runId`, and asserts the resumed stream continues from the aligned offset instead of restarting the agent.                                |
| Out-of-band cancel vs. plain disconnect | Add a case distinguishing `requestRunCancel`/`wasCancelRequested` (durable cancel — record ends `'aborted'`) from an unrequested disconnect on a detachable run (record stays `'running'`, resumable).     |
| New run-store backend                   | Run `runPersistenceConformance` from `packages/ai-persistence/src/testkit/` against it; it now pins `undefined` vs. explicit `false` on `cancelRequested` and absent vs. explicit `undefined` on `update`. |
| New sandbox provider                    | Run the journal conformance suite from `@tanstack/ai-sandbox/testkit` against it, using `makeFakeShellSpawn` (also from that testkit) to exercise the journal/claim/driver seam without a real sandbox.    |

## 1. Quick Start

```bash
# Install dependencies
pnpm install

# Run all E2E tests
pnpm --filter @tanstack/ai-e2e test:e2e

# Run with Playwright UI (useful for debugging)
pnpm --filter @tanstack/ai-e2e test:e2e:ui

# Run a specific spec
pnpm --filter @tanstack/ai-e2e test:e2e -- --grep "openai -- chat"

# Run only the tools-test specs
pnpm --filter @tanstack/ai-e2e test:e2e -- tests/tools-test/
```

## 2. Recording a New Fixture

```bash
# 1. Set your API keys
export OPENAI_API_KEY=sk-...
export ANTHROPIC_API_KEY=sk-ant-...

# 2. Start the app in record mode
pnpm --filter @tanstack/ai-e2e record

# 3. Navigate to the feature: http://localhost:3010/openai/tool-calling

# 4. Chat — aimock proxies to the real API and saves the fixture

# 5. Find it in testing/e2e/fixtures/recorded/

# 6. Stop the dev server (Ctrl+C)
```

## 3. Organizing the Recorded Fixture

Move from `recorded/` to the appropriate feature directory:

```bash
mv fixtures/recorded/openai-*.json fixtures/tool-calling/my-new-scenario.json
```

Clean up the fixture:

- **Simplify the `match` field** — use a unique `[prefix]` userMessage
- **Verify the `response`** — check content, toolCalls, or reasoning fields
- **Remove provider-specific artifacts** — fixtures should be provider-agnostic

**Important:** aimock uses **substring matching** for `userMessage`. Always use a unique `[prefix]` to prevent collisions:

```json
{
  "fixtures": [
    {
      "match": { "userMessage": "[myfeature] describe the guitar" },
      "response": {
        "content": "The Fender Stratocaster is a versatile electric guitar..."
      }
    }
  ]
}
```

Existing prefixes: `[chat]`, `[oneshot]`, `[reasoning]`, `[multiturn-1]`, `[multiturn-2]`, `[toolcall]`, `[parallel]`, `[approval]`, `[approval-deny]`, `[text-tool-text]`, `[structured]`, `[structured-stream]`, `[structured-stream-abort]`, `[agentic]`, `[mmimage]`, `[mmstruct]`, `[summarize]`, `[imagegen]`, `[tts]`, `[transcription]`, `[abort-test]`, `[error-test]`.

## 4. Writing a Test

Tests import from `./fixtures` to get the `testId` and `aimockPort` for parallel isolation:

```typescript
import { test, expect } from './fixtures'
import {
  sendMessage,
  waitForResponse,
  getLastAssistantMessage,
  featureUrl,
} from './helpers'
import { providersFor } from './test-matrix'

for (const provider of providersFor('my-feature')) {
  test.describe(`${provider} — my-feature`, () => {
    test('does the thing', async ({ page, testId, aimockPort }) => {
      await page.goto(featureUrl(provider, 'my-feature', testId, aimockPort))

      await sendMessage(page, '[myfeature] describe the guitar')
      await waitForResponse(page)

      const response = await getLastAssistantMessage(page)
      expect(response).toContain('Stratocaster')
    })
  })
}
```

For tool tests that use `sequenceIndex`, use `waitForAssistantText` — the agentic loop produces multiple responses:

```typescript
await sendMessage(page, '[toolcall] what guitars do you have in stock')
await waitForResponse(page)

const toolCalls = await getToolCalls(page)
expect(toolCalls[0].name).toBe('getGuitars')

// Wait for text response AFTER tool execution
await waitForAssistantText(page, 'Fender Stratocaster')
```

## 5. Adding a New Feature

1. **Add to `src/lib/types.ts`** — `Feature` union + `ALL_FEATURES` array
2. **Add to `src/lib/features.ts`** — define tools, modelOptions
3. **Add to `src/lib/feature-support.ts`** — mark which providers support it
4. **Add to `tests/test-matrix.ts`** — mirror the support matrix
5. **Create fixture** — `fixtures/my-new-feature/basic.json` with `[prefix]` userMessage
6. **Create test spec** — `tests/my-new-feature.spec.ts` using `providersFor()`

## 6. Adding a New Provider

1. **Add adapter factory to `src/lib/providers.ts`** — with `defaultHeaders` for `X-Test-Id`
2. **Add to `src/lib/feature-support.ts`** — mark which features it supports
3. **Add to `tests/test-matrix.ts`** — mirror the support matrix
4. **No fixture changes needed** — aimock translates to correct wire format

### Vertex (Gemini on Vertex AI)

`vertex` is the Gemini adapter with Vertex auth and the Vertex request path. It is not a new protocol.

The factory in `src/lib/providers.ts` calls `vertexText` with `vertexE2eConfig()` from `src/lib/vertex-e2e.ts`:

- `project` + `location` so `@google/genai` posts to `/v1/projects/{p}/locations/{l}/publishers/google/models/{m}:(generateContent|streamGenerateContent)`. aimock already serves that path.
- A dummy `googleAuthOptions.authClient` so the SDK does not look for Application Default Credentials in CI.
- `apiVersion: 'v1'`. The SDK default for Vertex is `v1beta1`, and aimock's Vertex handler only matches `/v1/…`.

Chat, tools, structured output, multimodal image, and summarize reuse the existing Gemini fixtures. Media, embedding, TTS, video, and Gemini Interactions stay off the Vertex row: those Gemini e2e mounts live under `/v1beta`, and Vertex uses a different path.

Claude on Vertex (`anthropicVertexText`) is not in this matrix. That SDK talks OAuth and a different Vertex URL that aimock does not mock.

### Vertex Grok and Vertex Mistral

`vertex-grok` is the Grok Responses adapter with Vertex auth. The factory in `src/lib/providers.ts` calls `grokVertexText` with:

- `baseURL` pointed at aimock `/v1`, so the OpenAI client posts `/v1/responses` like the xAI Grok row
- a dummy `authClient` so the factory does not look for Application Default Credentials
- the factory still prefixes the wire model with `xai/`

`vertex-mistral` is the Mistral chat adapter with Vertex auth. The factory calls `mistralVertexText` with `resolveRequestUrl` pointed at aimock `/v1/chat/completions`. That skips the Vertex publisher `:rawPredict` rewrite.

Both rows reuse the existing Grok and Mistral fixtures. Image, TTS, transcription, and embedding stay off these rows.

### Bedrock Converse

The `bedrock` and `bedrock-responses` matrix entries call `createBedrockText` with `api: 'chat'` and `api: 'responses'`. They exercise Bedrock's OpenAI-compatible endpoints through aimock's OpenAI replay.

The `bedrock-converse` entry runs the default Bedrock adapter against aimock. It uses a dummy key and the real AWS SDK to replay `/converse` and binary `/converse-stream` responses. Run it without AWS credentials from the repository root.

```bash
E2E_PROVIDERS=bedrock-converse pnpm --filter @tanstack/ai-e2e test:e2e --grep bedrock-converse
```

[The test adapter](src/lib/bedrock-converse.ts) uses HTTP/1.1 because aimock does not serve HTTP/2. The matrix reuses the chat, reasoning, tool, image and structured output fixtures. For structured streams, [global setup](global-setup.ts) sends the shared JSON as input to the forced `structured_output` tool. Other providers still get the original text.

To record a new response from AWS, set `BEDROCK_API_KEY` or `AWS_BEARER_TOKEN_BEDROCK`, leave `LLMOCK_URL` unset and run `pnpm --filter @tanstack/ai-e2e record`. Open `/bedrock-converse/chat` on the local app. The recorder forwards requests to Bedrock in `us-east-1`. Live requests can incur charges.

Six dedicated specs cover additional cases.

- Truncated tool calls at `length` and retry middleware hit native aimock replay with no mount prefix through the shared [fixtures/truncated-tool-call/basic.json](fixtures/truncated-tool-call/basic.json) fixture in [tests/bedrock-converse-truncated-tool-call.spec.ts](tests/bedrock-converse-truncated-tool-call.spec.ts).
- Prompt cache `metadata.cachePoint` placement, cache usage counters, `requestMetadata`, and `serviceTier` run against the `/bedrock-converse-cache` mount in [tests/bedrock-converse-cache.spec.ts](tests/bedrock-converse-cache.spec.ts).
- HTTP 400 `ValidationException` headers and `RUN_ERROR` reporting run against the `/bedrock-converse-error` mount in [tests/bedrock-converse-error.spec.ts](tests/bedrock-converse-error.spec.ts).
- Streams that end without `messageStop` and complete streams run against the `/bedrock-converse-incomplete-stream` mount in [tests/bedrock-converse-incomplete-stream.spec.ts](tests/bedrock-converse-incomplete-stream.spec.ts).
- Context overflow during structured streaming reports a run error and usage in [tests/bedrock-converse-structured-overflow.spec.ts](tests/bedrock-converse-structured-overflow.spec.ts).
- Structured output on a Claude model that rejects a forced tool runs against the `/bedrock-converse-structured-no-forced-tool` mount in [tests/bedrock-converse-structured-no-forced-tool.spec.ts](tests/bedrock-converse-structured-no-forced-tool.spec.ts).

Unit tests for the Converse translation layer and adapter live in [packages/ai-bedrock/tests/converse/](../../packages/ai-bedrock/tests/converse/).

### BytePlus (Ark) path handling and record-mode gap

BytePlus splits across two products, and the E2E wiring reflects that split:

- **Ark** (chat, Seedream image, Seedance video, Seed Audio 1.5) serves everything under `/api/v3`, so the chat, image, video and audio adapters get `baseURL: <mock>/api/v3`.
- **Seed Speech** (TTS, ASR) is a separate host with a separate key, and its adapters append `/api/v3/...` themselves — so they get the bare `<mock>` base.

Chat and image need **no mock changes**. aimock's compat-path normalizer rewrites any non-`/v1/`, non-`/v2/` path ending in a known OpenAI suffix to `/v1/<suffix>`, so `/api/v3/chat/completions` and `/api/v3/images/generations` land on the native handlers and the provider-agnostic fixtures apply unchanged. Seedream's request body differs from OpenAI's (`size` as a `1K`/`2K` token, no `n`, `watermark`), but aimock's image handler only reads `model` and `prompt` and answers with the `{ created, data: [...] }` envelope Seedream also returns.

Five endpoints have no aimock equivalent and are mounted in `global-setup.ts`, all on the `/api/v3` prefix — each returns `false` for paths it doesn't own so chat and image still fall through:

- `byteplusSeedanceMount()` — `POST`/`GET /contents/generations/tasks[/{id}]`
- `byteplusAudioMount()` — `POST /contents/generations` (Seed Audio 1.5)
- `byteplusTTSMount()` — `POST /tts/create` (Seed Audio 1.0) and `POST /text-to-speech/{voice_id}/streaming` (Seed TTS 3.0)
- `byteplusASRMount()` — `POST /auc/bigmodel/recognize/flash`

**Record-mode gap:** aimock's `RecordProviderKey` union has no `byteplus` entry, so `pnpm record` cannot proxy `ark.ap-southeast.bytepluses.com` or the Seed Speech host to capture real fixtures. Chat features reuse the existing provider-agnostic fixtures (aimock matches on message content, not provider); the media endpoints are served by the hand-written mounts listed above. Update those mounts by hand if the wire shapes change, and cross-check against the adapter unit tests in `packages/ai-byteplus/tests/`.

**SDK baseURL notes:**

- OpenAI, Grok: `LLMOCK_OPENAI` (with `/v1`) + `defaultHeaders`
- Groq: `LLMOCK_BASE` (SDK appends `/openai/v1/` internally) + `defaultHeaders`
- Anthropic: `LLMOCK_BASE` + `defaultHeaders`
- Gemini: `httpOptions: { baseUrl: LLMOCK_BASE, headers }`
- Vertex: `vertexE2eConfig(LLMOCK_BASE, headers)` (`project` + `location` + dummy auth + `apiVersion: 'v1'`)
- Vertex Grok: `grokVertexText` with `baseURL: LLMOCK_OPENAI`, dummy `authClient`, and `defaultHeaders`
- Vertex Mistral: `mistralVertexText` with `resolveRequestUrl` → `LLMOCK_BASE/v1/chat/completions`, dummy `authClient`, and `defaultHeaders`
- Ollama: `{ host: LLMOCK_BASE, headers }` (config object)
- OpenRouter: `serverURL` with `?testId=` query param (SDK doesn't support headers)
- BytePlus: `LLMOCK_BASE + /api/v3` + `defaultHeaders` for Ark (chat, image, video, audio); bare `LLMOCK_BASE` + `defaultHeaders` for Seed Speech (TTS, ASR)
- Z.AI: `LLMOCK_OPENAI` (OpenAI-compatible chat completions) + `defaultHeaders`

## 7. Adding a Tool Test Scenario

1. **Create fixture** — `fixtures/tools-test/my-scenario.json` with `[my-scenario] run test` userMessage
2. **Add tool definitions to `src/lib/tools-test-tools.ts`** if new tools needed
3. **Update `getToolsForScenario`** — map scenario to tools
4. **Add to `SCENARIO_LIST`** — for the UI dropdown
5. **Create test** in `tests/tools-test/` — use helpers from `tests/tools-test/helpers.ts`

## 8. Adding a Middleware Test

1. **Create fixture** — `fixtures/middleware-test/my-scenario.json`
2. **Add middleware to `src/routes/api.middleware-test.ts`** — new mode
3. **Add test to `tests/middleware.spec.ts`**

## 9. Fixture Matching Tips

- **`userMessage`** — **substring matching**, always use unique `[prefix]` strings
- **`sequenceIndex`** — tracks request count per match pattern per `X-Test-Id`. Use for multi-step tool flows.
- **`tool`** — matches when the model calls a specific tool
- **`model`** — matches a specific model name (avoid — breaks provider-agnosticism)
- Fixtures are matched in order — first match wins

## 10. Troubleshooting

- **Test times out**: Check `userMessage` in fixture exactly matches `sendMessage()` (including `[prefix]`)
- **Wrong fixture matched**: Overlapping `userMessage` substrings. Make prefixes more specific.
- **Tool test wrong response**: `sequenceIndex` counter issue. Each test gets a unique `X-Test-Id` for isolation — make sure you import `test` from `./fixtures`, not `@playwright/test`
- **Fixture works for OpenAI but not Anthropic**: Remove `model` from match field
- **Port 4010 already in use**: Kill stale aimock process. aimock starts in `globalSetup` and lives for the entire test run.

## Architecture

```
testing/e2e/
├── src/
│   ├── routes/
│   │   ├── $provider/$feature.tsx    # Dynamic chat UI per provider+feature
│   │   ├── tools-test.tsx            # Tools test page with event tracking
│   │   ├── middleware-test.tsx        # Middleware test page
│   │   ├── api.chat.ts               # Chat endpoint → aimock
│   │   ├── api.tools-test.ts         # Tools endpoint → aimock
│   │   └── api.middleware-test.ts     # Middleware endpoint → aimock + middleware
│   ├── lib/
│   │   ├── providers.ts              # Provider → adapter factory (X-Test-Id headers)
│   │   ├── features.ts               # Feature → config (tools, modelOptions)
│   │   ├── feature-support.ts        # Provider × feature support matrix
│   │   └── tools-test-tools.ts       # Server + client tool definitions
│   └── components/
│       └── ChatUI.tsx                # Chat interface with stop button + image rendering
├── fixtures/                         # aimock fixture JSON files (organized by feature)
├── test-assets/                      # Images for multimodal tests
├── global-setup.ts                   # Starts aimock on port 4010
├── global-teardown.ts                # Stops aimock
├── tests/
│   ├── fixtures.ts                   # Playwright fixture (testId + aimockPort)
│   ├── helpers.ts                    # sendMessage, waitForResponse, featureUrl, etc.
│   ├── test-matrix.ts                # providersFor() — which providers support which features
│   ├── *.spec.ts                     # Provider-coverage + advanced feature tests
│   └── tools-test/                   # Tool execution flow tests
│       ├── helpers.ts                # selectScenario, runTest, getMetadata, etc.
│       └── *.spec.ts                 # Tool scenario tests
└── playwright.config.ts              # fullyParallel: true, retries: 2, globalSetup/Teardown
```
