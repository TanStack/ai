# @tanstack/ai-generative-ui

## 0.2.1

### Patch Changes

- [#2532](https://github.com/TanStack/ai/pull/2532) [`71ab876`](https://github.com/TanStack/ai/commit/71ab8760ff522aa18c38ca9fa1830e7fa6e70ef6) - Reject `createSurface` A2UI operations with malformed inline `components` so `A2uiSurfaceStore` records an `op-malformed` diagnostic instead of throwing.

- Updated dependencies [[`527cf12`](https://github.com/TanStack/ai/commit/527cf128cc953e85c1adfb954dd02035a4372ac0), [`4f2ed1c`](https://github.com/TanStack/ai/commit/4f2ed1c6153db2ca3b3b148662633a05169dc7de), [`0bddbb3`](https://github.com/TanStack/ai/commit/0bddbb3747e24731812c0c0e006d1592abdff65a), [`f8160b5`](https://github.com/TanStack/ai/commit/f8160b5b7c4dd448c6298bdc193fa2df5b3a5563), [`76c4f52`](https://github.com/TanStack/ai/commit/76c4f524a8ebf20cf6833a69098ccfc18753eef7), [`6a18e9e`](https://github.com/TanStack/ai/commit/6a18e9e32c46b7be43b7fe92e2f56a5378990930), [`acc2a0b`](https://github.com/TanStack/ai/commit/acc2a0b441b7361e1f386d0d918a769d0fb8ddfa), [`97800bb`](https://github.com/TanStack/ai/commit/97800bb0cb951b8674f4d40279ac68d200be7211), [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad), [`b9302a1`](https://github.com/TanStack/ai/commit/b9302a1c2f8b3c06304e5def1a5e87b3964b5d3e), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`a109380`](https://github.com/TanStack/ai/commit/a109380f16ba62453112b683e9de39a043cdc198), [`46294dd`](https://github.com/TanStack/ai/commit/46294dd222592c414b1d1839e731cbff0da32c2a), [`56293f8`](https://github.com/TanStack/ai/commit/56293f8563ab8ef54eaaef30c9a196a1fb7b52d2), [`0f69074`](https://github.com/TanStack/ai/commit/0f69074a50275719745b8dd2b8f76ce167c13368), [`d1d6881`](https://github.com/TanStack/ai/commit/d1d6881b7be20f078aa7c0af4a68dfdb0095fa94), [`892ab57`](https://github.com/TanStack/ai/commit/892ab57f87120ac5ebbcb281abe8d772c0297f7c), [`c6f5cec`](https://github.com/TanStack/ai/commit/c6f5cecbc931e1c3e1a0ab49ae9dfcbc91596c4b), [`6d1d821`](https://github.com/TanStack/ai/commit/6d1d821701cd4aa0321490f0aae987c5f19661a4), [`28a5f1f`](https://github.com/TanStack/ai/commit/28a5f1ff95ed02f26f035b3ee843604f24574a4f), [`bbcfb12`](https://github.com/TanStack/ai/commit/bbcfb12f1ef3b3b1bf9cae2240c849106604dcf2), [`0f69074`](https://github.com/TanStack/ai/commit/0f69074a50275719745b8dd2b8f76ce167c13368)]:
  - @tanstack/ai@1.17.0
  - @tanstack/ai-persistence@1.3.0

## 0.2.0

### Minor Changes

- [#1927](https://github.com/TanStack/ai/pull/1927) [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98) - A2UI v0.9 surfaces as a parallel inbound ingress into the node-graph model.

  Agents that already speak Google/CopilotKit **A2UI** can now contribute UI into
  a host that renders Open Generative UI graphs — without the host growing a
  second UI stack. A2UI operations are translated into the existing graph model,
  so they flow through the same validator, bounded repair, renderer, and intent
  machinery as a native graph. Inbound only; implemented clean-room from the A2UI
  spec (Apache 2.0), no CopilotKit code.
  - New `A2uiSurfaceStore` (`@tanstack/ai-generative-ui`): consumes A2UI v0.9
    operations (`createSurface` / `updateComponents` / `updateDataModel` /
    `deleteSurface`), keeps per-`surfaceId` state, buffers ops that race ahead of
    creation, and materialises each surface as a `GraphDocument`. Flat-list → tree
    with a cycle guard; `{ path }` bindings resolved against the data model; input
    `value` bindings become §5.3 state binds (never a frozen literal, never a
    leaked `{ path }`).
  - `parseA2uiOperations` extracts ops from an `a2ui_operations` container, a JSON
    string, or a bare op; flat legacy shapes and unsupported versions are dropped
    **with a diagnostic**, never silently.
  - A data-driven catalog mapping profile (A2UI basic catalog + common CopilotKit
    BYOC widgets) with a per-catalogId override hook; unmapped components degrade
    per §9.3.
  - `classifyA2uiAction` / `a2uiActionToIntent` suggest an intent class
    (Action for world-changing verbs, else Submit); the host keeps the final say.
  - `GraphProvenance` gains the `a2ui` driver and a `context` field so a translated
    graph is distinguishable from a native one in audit; the validator preserves
    both.

  Outbound (OGUI → A2UI) export is out of scope — compute bindings and `Scene`
  make it lossy. See `packages/ai-generative-ui/src/a2ui/ADDENDUM.md`.

- [#1927](https://github.com/TanStack/ai/pull/1927) [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98) - Separate Generative UI core primitives from protocol adapters:
  - **`@tanstack/ai`**, **`@tanstack/ai-client`**, **`@tanstack/ai-react`**: add format-agnostic `genUI({ adapter })`, `defineGenUIAdapter()`, `genUiSurfaces({ adapter, messages })`, and `useGenUi({ adapter, messages })`.
  - **`@tanstack/ai`**, **`@tanstack/ai-client`**, **`@tanstack/ai-react`**: `useGenUi()` and `genUiSurfaces()` return one `GenUISurface` envelope (`id`, `status`, `document`, `issues`, `extra`) for every adapter, so render code does not change when you change the adapter.
  - **`@tanstack/ai-client`**, **`@tanstack/ai-react`**: add `useChat({ genUi: [adapter] })`. The chat client also sends the activity messages whose type a GenUI adapter lists in `client.sendActivityTypes`, so the server can edit a surface from an earlier turn. Other activity messages still stay in the browser.
  - **`@tanstack/ai-a2ui`**: add a first-class, native A2UI adapter (`a2ui()`) supporting A2UI 1.0 and v0.9 directly over `a2ui-surface` AG-UI activity events with full protocol fidelity.
  - **`@tanstack/ai-standard-ui`**: add an opt-in Standard UI adapter (`standardUI({ adapter })`) wrapping `@standard_ui/ag-ui` and `@standard_ui/client` (0.7). A2UI data updates keep their path across turns.
  - **`@tanstack/ai-generative-ui`**: extend `A2uiSurfaceStore` to also read A2UI 1.0 (`@path`, inline `createSurface`, `tabs`, `min`/`max`, `variant`, `formatString`, `null` deletions, bound action context) without adding `@standard_ui/*` or `zod` dependencies.

- [#1927](https://github.com/TanStack/ai/pull/1927) [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98) - Live data sources for Tier F iframe artifacts.

  A model can bind an artifact to a host-registered streaming data source via
  `create_artifact`'s new `dataSource: { name, params }` field; the host subscribes
  on mount and pushes each value into the sandboxed frame, where `useHostData()`
  re-renders in place — real-time updates without regenerating the artifact.
  - New `DataSourceRegistry` + `describeDataSourcesForPrompt` (`@tanstack/ai-generative-ui`),
    the streaming sibling of `ComputeRegistry`: the host registers named
    `subscribe(params, emit) => unsubscribe` sources, surfaced to the model in the
    system prompt the same way compute functions are.
  - The binding persists on `ArtifactRecord.dataSource` (threaded through create and
    revise) and is emitted on the `genui:artifact` pin event.
  - `FrameArtifactRenderer` gains a `subscribeData` prop: subscribe on mount, push
    each emission over the active bridge, unsubscribe on unmount; it also re-pushes
    the static `data` prop when it changes (previously a one-shot snapshot).
  - Live push uses the built-in `ogui/1` bridge (`host.data` → `useHostData`), which
    delivers reliably into a sandboxed opaque-origin iframe. The MCP Apps standards
    path still renders static artifacts.

  Live values stay host-authoritative, like `data` — the model renders what arrives,
  it does not compute it.

### Patch Changes

- [#2526](https://github.com/TanStack/ai/pull/2526) [`60ff5bc`](https://github.com/TanStack/ai/commit/60ff5bc060f810d631fe6defc051cc26b9000ff0) - Keep private artifacts with their owner. `read`, `list`, and `render` no longer return another owner's private artifact, and `revise` no longer replaces that owner.

- Updated dependencies [[`c5a31eb`](https://github.com/TanStack/ai/commit/c5a31eb62f51c368fdc9d609f49dbf97c20f26a5), [`687aabc`](https://github.com/TanStack/ai/commit/687aabc24e30c579713f13cdb178db95428e5667), [`7b7dc89`](https://github.com/TanStack/ai/commit/7b7dc892865191c21f3b80a1e5b404ba2addb987), [`b8ddd1c`](https://github.com/TanStack/ai/commit/b8ddd1ca462f82502c6288fed6bc211cf558d271), [`f27a6aa`](https://github.com/TanStack/ai/commit/f27a6aa1c61ded102549fc0544aa7871ec62dc53), [`b835085`](https://github.com/TanStack/ai/commit/b8350856d7961f311ff0f1a43c6f7d4fe457663e), [`3945afb`](https://github.com/TanStack/ai/commit/3945afb323664ba6676d8a022eda15b8280c0c47), [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98), [`07d1db3`](https://github.com/TanStack/ai/commit/07d1db332b04e271e04364874f5cb36a705f0418), [`19912ac`](https://github.com/TanStack/ai/commit/19912aca1df5006c0c12afcd2d32fb3af9ff3502), [`ab9f96c`](https://github.com/TanStack/ai/commit/ab9f96cd90fae45c73e7de369284f7a233530ee3), [`5e45218`](https://github.com/TanStack/ai/commit/5e4521811d21c4a02d982d7ce57dac7788859092), [`1601fcd`](https://github.com/TanStack/ai/commit/1601fcd6a8e1bd7fcc0ea98b448852f2c645dae4), [`179b6da`](https://github.com/TanStack/ai/commit/179b6dabe8c92371405c292de648585d89fb2dfb), [`d808481`](https://github.com/TanStack/ai/commit/d808481896f7fc5e5dfc2bceaaf26328bfe9292e), [`a555ae8`](https://github.com/TanStack/ai/commit/a555ae87c5b9aa80bee92520f7f452a4da0b9bee), [`40f3c67`](https://github.com/TanStack/ai/commit/40f3c6711133a30fe55bbd265075c12624584085), [`a244a07`](https://github.com/TanStack/ai/commit/a244a0763c606a3bcf2be31bcecbf08222a7fb1f), [`8b40380`](https://github.com/TanStack/ai/commit/8b40380cbfc709d94587e2594dbab5cfacd4ca26)]:
  - @tanstack/ai@1.15.0
  - @tanstack/ai-persistence@1.2.0
