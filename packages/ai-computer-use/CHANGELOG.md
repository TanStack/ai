# @tanstack/ai-computer-use

## 1.4.0

### Minor Changes

- [#2638](https://github.com/TanStack/ai/pull/2638) [`181bbd8`](https://github.com/TanStack/ai/commit/181bbd8e7e65318eb404b154ea671b4fb4fa7960) - Set `guardScreenshots: 'target'` to let an action run after a small screen change, such as a spinner or a text cursor. A click, move or scroll does not run if the screen changed near its point. No action runs if more than half of the screen changed.

  Predictive execution now uses `'target'` by default. Before, any changed pixel outside the menu bar stopped each action, so a task on a real desktop did not finish.

- [#2638](https://github.com/TanStack/ai/pull/2638) [`181bbd8`](https://github.com/TanStack/ai/commit/181bbd8e7e65318eb404b154ea671b4fb4fa7960) - When predictive execution makes no edits, for example because a requested app is not running, the task now continues with the screen tools instead of stopping.

  Without `execution.self`, a plan skips a picker that asks for "me", finishes the other steps and names the skipped picker in its result.

  `createComputerUse` calls `driver.warmup()` on a shared driver when you create it.

  A driver can set `volatileRegions` for screen areas that change on their own. With `guardScreenshots`, a change there no longer fails the action, but pointer input into that area does until the next screenshot. Planner prompts now state that tab switches, fills and picker choices are part of the plan, so the planner asks for screen tools less often.

  With `guardScreenshots`, a changed screen no longer fails the action. The action does not run, and the tool returns the screen as it is now with a note, so the model can act again. A color change of 2 levels or less per channel does not count as a change.

- [#2638](https://github.com/TanStack/ai/pull/2638) [`181bbd8`](https://github.com/TanStack/ai/commit/181bbd8e7e65318eb404b154ea671b4fb4fa7960) - Set `maxResolvedActions` on `createComputerUse` or the `computerUse` plugin to let the resolver take more than one action before model review. The default stays at one. Each action gets a separate turn and screenshot. The `maxResolvedTurns` limit still applies.

  Pass `{ quietMs, maxMs, pollMs }` to `screenshotDelay` to wait for a stable frame. Set `guardScreenshots: true` to compare the last full screenshot to the live screen before a provider input call.

- [#2637](https://github.com/TanStack/ai/pull/2637) [`e4085ab`](https://github.com/TanStack/ai/commit/e4085ab5db85e55ba8397d9000ef2cc480e07e23) - Use `geminiText` with `createComputerUse` to control a browser or desktop. Register the same tools, middleware and interrupt in `chat()`. Gemini can request approval before an action and receives a screenshot after it runs.

  The `actionResolver` option on `createComputerUse` now supports Gemini alongside OpenAI and Anthropic.

- [#2540](https://github.com/TanStack/ai/pull/2540) [`f0f28cf`](https://github.com/TanStack/ai/commit/f0f28cf2df5e4f2c8805e8122d8ddfc40507fa0d) - `localComputer()` lets a model inspect and operate the foreground window on macOS and Windows. Field values stay out of the tool result. By default, `computer.run()` reads available native controls before the first model call. Pass `initialObservation: false` to skip this read or `'screenshot'` for an image. With `readText`, the model can see static text and fill up to eight empty fields in one call. Each edit gets a local check. Desktop screenshots and input remain available.

  Call `computer.run({ adapter, task, fallbackAdapter })` for one chat task. The optional fallback runs only on failure before the first tool call. Set `reasoning` and `fallbackReasoning` to tune the two models separately. Add `browser: playwrightAdapter()` to the local driver and pass `target: 'browser'` to `run` or `runPlan` for a separate browser context.

  With `browser: playwrightAdapter()` on a local driver, the model can switch between the desktop and a separate browser in one chat. Register `computer.tools`, `computer.middleware` and `computer.interrupt` as usual. A task with an explicit target stays on that target.

  Pass `controls: { mac, windows }` to `localComputer`. Each entry accepts native options, a window selector or a session. Only the current platform's selector runs. You can still pass a single session.

  Use `runPlan({ steps })` for an approved sequence. The runner checks names, order, arguments and visible field values. Provide a `verify` function for button presses, insertions and submissions. Add a `planner` with a streaming text adapter and an optional fallback to request actions from a model.

  On Windows, choose a window with `listWindowsApplications()`. Pass its `pid` and `hwnd` to `windowsControls`. For a web page, you can require an exact URL. A mixed checkbox reports `selected: null` and offers no actions.

  For custom policies, check each action with `allow` and its effect with `verifyStep`. On macOS, button lookups and presses accept a hit on the button’s own passive label. The Mac driver batches accessibility reads and supports `confirm` on focused fields.

  In Chromium on a Mac, `insert` writes directly to an empty or fully selected plain text area. It sends no keystrokes and leaves the clipboard alone.

  `streamControlPlan` accepts groups of up to eight predicted actions. The runner checks each action against live controls and the shared action limit.

  Call `listMacApplications()` to find the foreground app. Choose which controls to expose with `modelControlPlan`. Pass `planner` and `permissions` to `createComputerUse` or the harness plugin to give a chat model only the `computer_plan` tool.

  Send Mac keyboard shortcuts with their modifier flags. With accessibility enabled on macOS 14 or later, the local driver uses ScreenCaptureKit for screenshots and zoom.

  With adaptive screenshot timing, a screenshot-only request returns after the quiet period even when the screen has not changed.

  Streamed control plans read one action ahead while the current action runs. With `realtime` on, `localComputer()` monitors native controls and streams Mac screen frames on macOS 14 or later. Use `allowMenu` to approve native menu paths. Call `driver.close()` after each task.

  Use `execution: { strategy: 'predictive', planner, fallback }` to plan from native controls or named browser fields. When no controls are available, the chat adapter gets a screenshot. Screen actions check the latest frame by default. Set `strategy: 'standard'` on `run` to skip prediction for one task. A custom `execution.allow` policy keeps the task limited to control actions. The driver verifies blank field edits locally. On macOS it can also switch tabs and running apps and select Chromium list options. Use `driver.warmup?.()` to start foreground control checks before the first command and `driver.stopCapture?.()` to stop screen capture between commands.

### Patch Changes

- Updated dependencies [[`527cf12`](https://github.com/TanStack/ai/commit/527cf128cc953e85c1adfb954dd02035a4372ac0), [`4f2ed1c`](https://github.com/TanStack/ai/commit/4f2ed1c6153db2ca3b3b148662633a05169dc7de), [`0bddbb3`](https://github.com/TanStack/ai/commit/0bddbb3747e24731812c0c0e006d1592abdff65a), [`c3ae9e5`](https://github.com/TanStack/ai/commit/c3ae9e5d4eee76212fbb3ca1f55eb8914a6e9478), [`93dab2d`](https://github.com/TanStack/ai/commit/93dab2d8df36b4f544208c27ef54898d357f784d), [`f8160b5`](https://github.com/TanStack/ai/commit/f8160b5b7c4dd448c6298bdc193fa2df5b3a5563), [`97125f0`](https://github.com/TanStack/ai/commit/97125f02fa869c9588e65005a3b2ec424bea75ef), [`76c4f52`](https://github.com/TanStack/ai/commit/76c4f524a8ebf20cf6833a69098ccfc18753eef7), [`6a18e9e`](https://github.com/TanStack/ai/commit/6a18e9e32c46b7be43b7fe92e2f56a5378990930), [`acc2a0b`](https://github.com/TanStack/ai/commit/acc2a0b441b7361e1f386d0d918a769d0fb8ddfa), [`97800bb`](https://github.com/TanStack/ai/commit/97800bb0cb951b8674f4d40279ac68d200be7211), [`f37c429`](https://github.com/TanStack/ai/commit/f37c4295b4034718eda14b1716071e0acd8731d6), [`4661097`](https://github.com/TanStack/ai/commit/46610972de4d8465edf6e06d8db164d20f174ad8), [`fc7b44e`](https://github.com/TanStack/ai/commit/fc7b44ef90d9e66f6caf11b00db0e18dc4b78ced), [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad), [`b9302a1`](https://github.com/TanStack/ai/commit/b9302a1c2f8b3c06304e5def1a5e87b3964b5d3e), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`46d0819`](https://github.com/TanStack/ai/commit/46d08190890b5193e7df4d4530552a8b87a57570), [`e4085ab`](https://github.com/TanStack/ai/commit/e4085ab5db85e55ba8397d9000ef2cc480e07e23), [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad), [`7f32e53`](https://github.com/TanStack/ai/commit/7f32e53012cfa8e44bff5107acb6a5733dd15312), [`a109380`](https://github.com/TanStack/ai/commit/a109380f16ba62453112b683e9de39a043cdc198), [`56293f8`](https://github.com/TanStack/ai/commit/56293f8563ab8ef54eaaef30c9a196a1fb7b52d2), [`0f69074`](https://github.com/TanStack/ai/commit/0f69074a50275719745b8dd2b8f76ce167c13368), [`d1d6881`](https://github.com/TanStack/ai/commit/d1d6881b7be20f078aa7c0af4a68dfdb0095fa94), [`892ab57`](https://github.com/TanStack/ai/commit/892ab57f87120ac5ebbcb281abe8d772c0297f7c), [`c6f5cec`](https://github.com/TanStack/ai/commit/c6f5cecbc931e1c3e1a0ab49ae9dfcbc91596c4b), [`6d1d821`](https://github.com/TanStack/ai/commit/6d1d821701cd4aa0321490f0aae987c5f19661a4), [`28a5f1f`](https://github.com/TanStack/ai/commit/28a5f1ff95ed02f26f035b3ee843604f24574a4f), [`bbcfb12`](https://github.com/TanStack/ai/commit/bbcfb12f1ef3b3b1bf9cae2240c849106604dcf2), [`54aa80a`](https://github.com/TanStack/ai/commit/54aa80a2a4b2f70649d0c92f41c68823fdbc423d)]:
  - @tanstack/ai@1.17.0
  - @tanstack/ai-utils@1.3.0
  - @tanstack/ai-openai@1.6.0
  - @tanstack/ai-harness@0.11.0

## 1.3.1

### Patch Changes

- Updated dependencies [[`995830b`](https://github.com/TanStack/ai/commit/995830b8636bb926f98823c7c8fc71a5aad76ee3), [`829b0ef`](https://github.com/TanStack/ai/commit/829b0ef5d7c2c6bc9607cfbbbcef9a9ef5c6caf3), [`cb1c380`](https://github.com/TanStack/ai/commit/cb1c380a87f09853e616e90ad5d2557e2b37684a)]:
  - @tanstack/ai-harness@0.10.0

## 1.3.0

### Minor Changes

- [#2528](https://github.com/TanStack/ai/pull/2528) [`1350273`](https://github.com/TanStack/ai/commit/13502734b8269c27b364bdffc60033268af38005) - Answer routine computer-use turns with your own fast code.
  - `@tanstack/ai`: new `onBeforeModelCall` middleware hook. It runs before each model call. Return `{ text }` or `{ toolCalls }` to answer the call without the model. `chat()` sends the turn as the chunks of a model call, counts it as an iteration, and sets `metadata.tanstack.answeredBy` on its `RUN_FINISHED`.
  - `@tanstack/ai-computer-use`: new `actionResolver` and `maxResolvedTurns` options on `createComputerUse`. The resolver gets the latest screenshot and returns one action, or `undefined` to let the model take the turn. After an action that changes the page, the model takes the next turn. Works with the OpenAI and Anthropic adapters.

### Patch Changes

- [#2527](https://github.com/TanStack/ai/pull/2527) [`d8f9bab`](https://github.com/TanStack/ai/commit/d8f9bab93fccde441f9b2267b351e83ab0217863) - A normal computer action now returns its screenshot 250 ms after the action. The default was 500 ms. If a page updates slowly or animates for a long time, set `screenshotDelay` in `createComputerUse`.

- Updated dependencies [[`1350273`](https://github.com/TanStack/ai/commit/13502734b8269c27b364bdffc60033268af38005), [`6cb0d20`](https://github.com/TanStack/ai/commit/6cb0d205913cda94b7110b2509e70cb8944d8a56)]:
  - @tanstack/ai@1.16.0
  - @tanstack/ai-harness@0.9.0

## 1.2.0

### Minor Changes

- [#2529](https://github.com/TanStack/ai/pull/2529) [`72be8b6`](https://github.com/TanStack/ai/commit/72be8b6eb5e654d9dc52a8397928e9d54db9e009) - When one model turn has several Anthropic computer calls, only the last call that takes a screenshot waits `screenshotDelay` and returns a screenshot. Each earlier call runs with no wait and returns a short text. Set `batchScreenshots: false` on `createComputerUse` to give each call its own wait and screenshot.

### Patch Changes

- [#2533](https://github.com/TanStack/ai/pull/2533) [`4bbb9e2`](https://github.com/TanStack/ai/commit/4bbb9e24fd0cada9bfd425e8538be35a03ac1fdf) - A batched Anthropic computer call no longer promises a screenshot that may not come. Its text now says a later action returns the screenshot, and tells the model to take one if that action fails. A later computer call with no `action` no longer makes an earlier call skip its screenshot.

- Updated dependencies [[`c5a31eb`](https://github.com/TanStack/ai/commit/c5a31eb62f51c368fdc9d609f49dbf97c20f26a5), [`687aabc`](https://github.com/TanStack/ai/commit/687aabc24e30c579713f13cdb178db95428e5667), [`7b7dc89`](https://github.com/TanStack/ai/commit/7b7dc892865191c21f3b80a1e5b404ba2addb987), [`b8ddd1c`](https://github.com/TanStack/ai/commit/b8ddd1ca462f82502c6288fed6bc211cf558d271), [`f27a6aa`](https://github.com/TanStack/ai/commit/f27a6aa1c61ded102549fc0544aa7871ec62dc53), [`b835085`](https://github.com/TanStack/ai/commit/b8350856d7961f311ff0f1a43c6f7d4fe457663e), [`3945afb`](https://github.com/TanStack/ai/commit/3945afb323664ba6676d8a022eda15b8280c0c47), [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98), [`f7425e1`](https://github.com/TanStack/ai/commit/f7425e102fed5d2e96ffc57ac9a85fcddb206f42), [`8f063d7`](https://github.com/TanStack/ai/commit/8f063d761144163e52c264a0812fda5328bd57fc), [`875583a`](https://github.com/TanStack/ai/commit/875583ae107a94d9841ba4523e4521d623175b8c), [`2f36081`](https://github.com/TanStack/ai/commit/2f36081798bcca2f0ff0b900ff4d7225171fa3e4), [`144a47e`](https://github.com/TanStack/ai/commit/144a47e711e246fe7c62cdaaa5bb542aac8bcf1d), [`27edf16`](https://github.com/TanStack/ai/commit/27edf162e18680161e9f931a435b185531a3a457), [`07d1db3`](https://github.com/TanStack/ai/commit/07d1db332b04e271e04364874f5cb36a705f0418), [`00b992c`](https://github.com/TanStack/ai/commit/00b992ccbe838b7cad779eca4a7a7a5c1f39eb3f), [`47792bc`](https://github.com/TanStack/ai/commit/47792bcfb4ff7a877447b62e27d1b86ee6d22b1e), [`e3ce468`](https://github.com/TanStack/ai/commit/e3ce4680c4e99c301e0ab96e91df4b3cf24a1ea9), [`19912ac`](https://github.com/TanStack/ai/commit/19912aca1df5006c0c12afcd2d32fb3af9ff3502), [`ab9f96c`](https://github.com/TanStack/ai/commit/ab9f96cd90fae45c73e7de369284f7a233530ee3), [`5e45218`](https://github.com/TanStack/ai/commit/5e4521811d21c4a02d982d7ce57dac7788859092), [`1601fcd`](https://github.com/TanStack/ai/commit/1601fcd6a8e1bd7fcc0ea98b448852f2c645dae4), [`179b6da`](https://github.com/TanStack/ai/commit/179b6dabe8c92371405c292de648585d89fb2dfb), [`d808481`](https://github.com/TanStack/ai/commit/d808481896f7fc5e5dfc2bceaaf26328bfe9292e), [`c8a0b45`](https://github.com/TanStack/ai/commit/c8a0b45587f1f2771444f6feed0b1414462cb520), [`a555ae8`](https://github.com/TanStack/ai/commit/a555ae87c5b9aa80bee92520f7f452a4da0b9bee), [`5ea87a0`](https://github.com/TanStack/ai/commit/5ea87a0dd20ca99a089d9833ff0d22541d7e7038), [`40f3c67`](https://github.com/TanStack/ai/commit/40f3c6711133a30fe55bbd265075c12624584085), [`a244a07`](https://github.com/TanStack/ai/commit/a244a0763c606a3bcf2be31bcecbf08222a7fb1f), [`60440e0`](https://github.com/TanStack/ai/commit/60440e01eaf52ad00d01cd7af8b7411bb05c3f31), [`8b40380`](https://github.com/TanStack/ai/commit/8b40380cbfc709d94587e2594dbab5cfacd4ca26)]:
  - @tanstack/ai@1.15.0
  - @tanstack/ai-harness@0.9.0
  - @tanstack/ai-utils@1.2.0

## 1.1.6

### Patch Changes

- Updated dependencies [[`876776b`](https://github.com/TanStack/ai/commit/876776bc932156e483e1c6eeae0a0191fc96bff5)]:
  - @tanstack/ai-harness@0.8.0

## 1.1.5

### Patch Changes

- Updated dependencies [[`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`014da3a`](https://github.com/TanStack/ai/commit/014da3a4ca8bfbfaadad8423e2749a9ce5564187), [`a88ee8d`](https://github.com/TanStack/ai/commit/a88ee8d963aa3693064282b2d7e19640472b484c), [`7ba3926`](https://github.com/TanStack/ai/commit/7ba3926652519bc0e1ea74e660ef7d0a0d6a37a6), [`7aacd3f`](https://github.com/TanStack/ai/commit/7aacd3fd0b24fb584d52fdf925c92faaef98ab87), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868), [`2d89b06`](https://github.com/TanStack/ai/commit/2d89b062d92a3eef44406c015bf6d0ff2b47e6a4), [`a7501eb`](https://github.com/TanStack/ai/commit/a7501eb0a2223b079076bd106c257803742b0e6c), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868)]:
  - @tanstack/ai@1.12.0
  - @tanstack/ai-harness@0.7.0

## 1.1.4

### Patch Changes

- Updated dependencies [[`7a5d2fe`](https://github.com/TanStack/ai/commit/7a5d2fe0647b60c5502dde06f89f7928859402f9), [`3de8236`](https://github.com/TanStack/ai/commit/3de823636b060231732d09efa04541ead64645bd), [`9959e0b`](https://github.com/TanStack/ai/commit/9959e0b4157318c2c7ced280de64d3931046199e), [`53cbb4c`](https://github.com/TanStack/ai/commit/53cbb4cc4ad9772c94394cf236723795898bb993), [`f6a2e66`](https://github.com/TanStack/ai/commit/f6a2e66ca2695550ef1c10c2e5fae94c686e8b0f), [`27fcd3f`](https://github.com/TanStack/ai/commit/27fcd3f6fa0551e1fd3bbf7ab655a4d4b0b7aee7), [`7cfd902`](https://github.com/TanStack/ai/commit/7cfd90249c6c53909e8addc6e15959936bfaa3b1), [`52c3a23`](https://github.com/TanStack/ai/commit/52c3a23878e8e25fcef53c4079fef6bb5a945e8d), [`de3cf8e`](https://github.com/TanStack/ai/commit/de3cf8e9cfc78280c9390b13e52eb51101f34bbd), [`80377f6`](https://github.com/TanStack/ai/commit/80377f6634f6b86584744fa6459b19dee9a39c82)]:
  - @tanstack/ai@1.10.0
  - @tanstack/ai-harness@0.6.0

## 1.1.3

### Patch Changes

- Updated dependencies [[`92e8799`](https://github.com/TanStack/ai/commit/92e8799d48bb80106234df5d700674f318c56bef), [`8856bf6`](https://github.com/TanStack/ai/commit/8856bf63f2305d428f613063c97c68f1219c23f5), [`3e9a35d`](https://github.com/TanStack/ai/commit/3e9a35df8eb725a1a783777ce87335a98eab544e), [`e5bb4d5`](https://github.com/TanStack/ai/commit/e5bb4d5e666663664321ea2d3c6cf06176c3d942), [`267c2ac`](https://github.com/TanStack/ai/commit/267c2ac6d18d2e56caadcc64323f99437fc73ca7), [`f25954a`](https://github.com/TanStack/ai/commit/f25954a2867ceacaad11c0a5995ba742e2201934), [`a686f36`](https://github.com/TanStack/ai/commit/a686f360090bec30263ec194742b11333b4d9621), [`ca20519`](https://github.com/TanStack/ai/commit/ca205198b06d2a392152b0a91ecc495a0982620c), [`c695ada`](https://github.com/TanStack/ai/commit/c695ada5091e7022bf13b235220645ceb65d43b0)]:
  - @tanstack/ai@1.9.0
  - @tanstack/ai-harness@0.5.0

## 1.1.2

### Patch Changes

- Updated dependencies [[`4b00243`](https://github.com/TanStack/ai/commit/4b002432487ce34547162b6f3f0492b4b936aa61), [`009b480`](https://github.com/TanStack/ai/commit/009b480b9b88c074f1a52ea8eacd8de5ea6432fc)]:
  - @tanstack/ai@1.8.0
  - @tanstack/ai-harness@0.4.0

## 1.1.1

### Patch Changes

- Updated dependencies [[`e8546f9`](https://github.com/TanStack/ai/commit/e8546f90834ace0129c4e2b5491909ea87e07f20), [`5fd5355`](https://github.com/TanStack/ai/commit/5fd535501784df0102880470835913ceec3a8e1e), [`9393839`](https://github.com/TanStack/ai/commit/9393839d380dde91fa91e81b5e92448610e9782a), [`215e339`](https://github.com/TanStack/ai/commit/215e3396eb907054baddbf3423da8bc3e90ecf50), [`7157ef3`](https://github.com/TanStack/ai/commit/7157ef3e8556ac23c350822ba0f3c4bbf0abb118)]:
  - @tanstack/ai@1.3.0
  - @tanstack/ai-harness@0.3.0

## 1.1.0

### Minor Changes

- [#1978](https://github.com/TanStack/ai/pull/1978) [`4caefd7`](https://github.com/TanStack/ai/commit/4caefd7cb6783766fb2bdb9d34d65b367624dd32) - `ComputerDriverFactory.create({ threadId, signal })` gets the abort signal of the tool call that needs the machine.

- [#1978](https://github.com/TanStack/ai/pull/1978) [`4caefd7`](https://github.com/TanStack/ai/commit/4caefd7cb6783766fb2bdb9d34d65b367624dd32) - Each `ComputerDriver` action takes an optional `signal`, for example `move(x, y, { signal })` and `click(x, y, { button, count, signal })`. The computer tools pass the abort signal of the tool call to each action. An abort also stops the `wait` and `hold_key` waits and the wait before the screenshot. `keyUp` and `mouseUp` get no signal, so held keys and buttons are released after an abort.

### Patch Changes

- [#1976](https://github.com/TanStack/ai/pull/1976) [`5f62940`](https://github.com/TanStack/ai/commit/5f62940bb15c871a205de70e4e6b58fbe5016960) - An aborted computer action no longer runs when it waits in the queue. A `wait`, `hold_key`, a repeated key press, a `navigate`, or the next action of a batch now stops when the call aborts. Held keys are still released. A drag does not start after an abort. A drag that started goes to its end point, because a release in the middle drops the item at the wrong point.

- Updated dependencies [[`5f62940`](https://github.com/TanStack/ai/commit/5f62940bb15c871a205de70e4e6b58fbe5016960), [`9ac67f3`](https://github.com/TanStack/ai/commit/9ac67f3acbcecee88714503b205d602560fdc8c6), [`9ac67f3`](https://github.com/TanStack/ai/commit/9ac67f3acbcecee88714503b205d602560fdc8c6), [`4caefd7`](https://github.com/TanStack/ai/commit/4caefd7cb6783766fb2bdb9d34d65b367624dd32), [`e17cae7`](https://github.com/TanStack/ai/commit/e17cae7aa40ce5ebe0e78496931d49c793bdaf41), [`d6ead13`](https://github.com/TanStack/ai/commit/d6ead13def85f91782e20d6c1b8755fdf1c836c2), [`450950d`](https://github.com/TanStack/ai/commit/450950da860d58047c654c1497ddb48d651f9076), [`07d2e42`](https://github.com/TanStack/ai/commit/07d2e429c456a31d35748fecf7d8f8c0795eff31), [`13b1ca9`](https://github.com/TanStack/ai/commit/13b1ca918a0ac36761db2a6226973c5330d4221d), [`09dde65`](https://github.com/TanStack/ai/commit/09dde65b9fdcc312fd0459c98328c23abd1406cb)]:
  - @tanstack/ai-harness@0.2.0
  - @tanstack/ai@1.1.0
  - @tanstack/ai-utils@1.0.1

## 1.0.0

### Major Changes

- [#1840](https://github.com/TanStack/ai/pull/1840) [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e) - TanStack AI 1.0.0. This release removes every API that was deprecated in 0.x. Read the upgrade guide before you upgrade: https://tanstack.com/ai/latest/docs/migration/v1
  - Removed all `@deprecated` exports, options, fields, and type aliases. Each one has a replacement that already shipped in 0.x.
  - Removed `addToolApprovalResponse()` from `ChatClient` and every chat hook. Resolve the bound `tool-approval` interrupt with `resolveInterrupt` instead. The devtools event `tools:approval:responded` is also removed.
  - Removed the old wire formats: the CUSTOM `approval-requested` and `tool-input-available` events, the `[DONE]` SSE line, the `data` copy of `forwardedProps`, pre-binding interrupt descriptors and their `approval_required` and `client_tool_input` reasons, and the STEP events that adapters sent next to `REASONING_*` events. Use a 1.0 client with a 1.0 server.
  - Removed the `toolName` alias from `TOOL_CALL_START` chunks. Read `toolCallName` instead.
  - `threadId` is now required on `useChat` and every other chat hook, `ChatClient`, the generation hooks and clients, `chat()`, `summarize()`, the generation functions, `codeModeWithSnippets()`, `selectRelevantSnippets()`, `CompactionContext`, and `SummarizeInput`. TanStack AI no longer makes a thread id for you. Pass a stable id for each conversation. `createChatHook` factory options no longer take `threadId`: pass it on each hook call. Octane generation hooks take `threadId` instead of `id`. `@tanstack/ai-sandbox` removes `resolveDurableThreadId` and `DurableThreadIdRequiredError`.
  - The published `@tanstack/ai-octane/ui` types are now strict. `UI.Messages`, `UI.Message`, `UI.Part`, and `UI.Interrupts` type their render children. `ToolProps` types `part.input` and `part.output` for the named tool. `toolsComponents` and `interruptsComponents` are required when the chat options declare tools or named interrupts. Code that relied on the old loose types can fail to compile.
  - A connection adapter's `connect()` and `send()` need the run context (with `threadId`) as their fourth argument. `ChatClient` and the generation clients pass it.
  - `@tanstack/ai-sandbox`: `createToolBridgeCore()`, `startHostToolBridge()`, a `ToolBridgeProvisioner`, and `executeHostTool()` take a required `threadId`. Bridged tools get it in their context.
  - `@tanstack/ai-sandbox`: the harness tool bridge and `executeHostTool()` refuse a tool with `needsApproval`. Before, the tool ran with no approval. Remove `needsApproval`, or run the tool with an HTTP adapter.
  - `stream()` and `rpcStream()` pass the AG-UI `RunAgentInput` for the run as the fourth factory argument, the same body the HTTP adapters send. Read it on the server with `chatParamsFromRequestBody()` or `generationParamsFromBody()`, so `threadId`, `runId`, and interrupt `resume` reach a server function. `RunAgentInput` is exported from `@tanstack/ai/client`.
  - A generation `fetcher` gets `threadId` and `runId` in its second argument, next to `signal` and `headers`. Pass them to the server generation call.
  - `generationParamsFromBody()` and `generationParamsFromRequest()` read the generation input from `forwardedProps`. A server that reads `body.data` gets `undefined`. Read `body.forwardedProps` instead. They also require `threadId` and `runId` and return them as strings, the same as `chatParamsFromRequestBody()` and the AG-UI `RunAgentInput`. A body that holds only the input is rejected.
  - Removed the readers for data saved in old 0.x formats (old Cloudflare run-log records, a bare `UIMessage[]` from client persistence, artifact records without `blobKey`).
  - Removed provider models that are shut down.
  - `@tanstack/ai-react-ui`, `@tanstack/ai-solid-ui`, and `@tanstack/ai-vue-ui` get no 1.0 release. Import from `@tanstack/ai-react/ui`, `@tanstack/ai-solid/ui`, or `@tanstack/ai-vue/ui`.

### Minor Changes

- [#1755](https://github.com/TanStack/ai/pull/1755) [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983) - Add `computerUse()` in `@tanstack/ai-computer-use/harness`: computer use as a harness plugin.
  - Each screenshot goes to the media store of the session. The transcript and the log keep a small `harness-media:` reference.
  - The model gets only the newest `keepScreenshots` screenshots (3 by default). An older one goes to the model as a 1x1 image.
  - A call with OpenAI safety checks asks the user through `permissions()`, each time. Without `permissions()`, the call is refused.
  - The `plan` mode of `permissions()` refuses the `computer` tool.

  `@tanstack/ai-harness` is an optional peer dependency of `@tanstack/ai-computer-use`.

  A plugin can now store a file with `ctx.session.putMedia(upload)`, and put `mediaPart(record)` in a tool result.

### Patch Changes

- Updated dependencies [[`fcbd199`](https://github.com/TanStack/ai/commit/fcbd199a66b553acef0b81bc76c4b4acd7fde6a9), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`959f43e`](https://github.com/TanStack/ai/commit/959f43e4b11112f2c097f642bdec34d8d0f83e27), [`a5c2af3`](https://github.com/TanStack/ai/commit/a5c2af3e93b8359209ea3c44856e4c06599387dc), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`fa2a291`](https://github.com/TanStack/ai/commit/fa2a291f5526f6dec9a91fe5b71de15dfaf59ec7), [`f7e7cce`](https://github.com/TanStack/ai/commit/f7e7cce8f2d543a7480b626b7985417e054bfd8d), [`7a0a48b`](https://github.com/TanStack/ai/commit/7a0a48bac8b531a90e768c87cb645da2fc8d3f31), [`468063c`](https://github.com/TanStack/ai/commit/468063c07cd904be97b154b415163c23510834b2), [`fe83aa0`](https://github.com/TanStack/ai/commit/fe83aa05fe2346c50693664d4a4896d4fc1fea5a), [`781a3a8`](https://github.com/TanStack/ai/commit/781a3a82c870e246deff23c7aca32094e9aaaf2f), [`39abb7e`](https://github.com/TanStack/ai/commit/39abb7ed172b4357bc04a39fc6cf7c3577f77cf3), [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e)]:
  - @tanstack/ai@1.0.0
  - @tanstack/ai-harness@0.1.0
  - @tanstack/ai-utils@1.0.0

## 0.1.0

### Minor Changes

- [#1837](https://github.com/TanStack/ai/pull/1837) [`824ee98`](https://github.com/TanStack/ai/commit/824ee98060983dd2b5728f288cecefa6a1250325) - Add computer use that runs the same code on OpenAI and on Anthropic. A driver controls the machine. The Playwright and sandbox drivers give each thread its own machine.

  New packages:
  - `@tanstack/ai-computer-use` adds `createComputerUse()`. It returns `tools`, a middleware, a safety-check interrupt, and `close`. Each `threadId` gets its own machine, action queue, and approvals. A thread that stays idle for `idleTimeout` (10 minutes by default) closes.
  - `@tanstack/ai-computer-playwright` adds `playwrightComputer()`, which opens one browser page for each thread. `createPlaywrightComputerDriver()` controls one page that you give it. Both add a `navigate` tool that opens `http:` and `https:` URLs.
  - `@tanstack/ai-computer-sandbox` adds `sandboxComputer()`, which creates one Linux desktop sandbox for each thread from any `@tanstack/ai-sandbox` provider, like `e2bSandbox({ template: 'desktop' })`. `createSandboxComputerDriver()` controls one sandbox that you give it.
  - `@tanstack/ai-computer-local` adds `localComputer()`, which lets the model use the mouse, keyboard, and main screen of the machine that runs `chat()`. It works on Windows, macOS, and Linux with `@jitsi/robotjs`.

  Changes in existing packages:
  - `@tanstack/ai` adds `threadId` to `ToolExecutionContext`. It also adds the computer tool metadata reader in `@tanstack/ai/adapter-internals`.
  - `@tanstack/ai-anthropic` and `@tanstack/openai-base` send the generic computer tool to the model as the native computer tool of the provider.
  - `@tanstack/ai-openai` marks the models that support the `computer` tool.

  ```ts
  const computerUse = createComputerUse({
    driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
  })

  chat({
    adapter,
    messages,
    threadId,
    tools: computerUse.tools,
    middleware: [computerUse.middleware],
    interrupts: [computerUse.interrupt],
  })

  await computerUse.close(threadId) // one thread
  await computerUse.close() // every thread, and the browser
  ```

  The `ai-core` agent skill routes computer use to `@tanstack/ai-computer-use` and its three drivers.

### Patch Changes

- Updated dependencies [[`824ee98`](https://github.com/TanStack/ai/commit/824ee98060983dd2b5728f288cecefa6a1250325)]:
  - @tanstack/ai@0.71.0
