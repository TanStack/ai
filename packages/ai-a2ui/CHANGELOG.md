# @tanstack/ai-a2ui

## 0.2.1

### Patch Changes

- [#2531](https://github.com/TanStack/ai/pull/2531) [`39d5c0d`](https://github.com/TanStack/ai/commit/39d5c0d01e942b2e681e626df9c0a74bde68f310) - Preserve existing data model values when `updateDataModel` deletes a nonexistent nested path.

## 0.2.0

### Minor Changes

- [#1927](https://github.com/TanStack/ai/pull/1927) [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98) - Separate Generative UI core primitives from protocol adapters:
  - **`@tanstack/ai`**, **`@tanstack/ai-client`**, **`@tanstack/ai-react`**: add format-agnostic `genUI({ adapter })`, `defineGenUIAdapter()`, `genUiSurfaces({ adapter, messages })`, and `useGenUi({ adapter, messages })`.
  - **`@tanstack/ai`**, **`@tanstack/ai-client`**, **`@tanstack/ai-react`**: `useGenUi()` and `genUiSurfaces()` return one `GenUISurface` envelope (`id`, `status`, `document`, `issues`, `extra`) for every adapter, so render code does not change when you change the adapter.
  - **`@tanstack/ai-client`**, **`@tanstack/ai-react`**: add `useChat({ genUi: [adapter] })`. The chat client also sends the activity messages whose type a GenUI adapter lists in `client.sendActivityTypes`, so the server can edit a surface from an earlier turn. Other activity messages still stay in the browser.
  - **`@tanstack/ai-a2ui`**: add a first-class, native A2UI adapter (`a2ui()`) supporting A2UI 1.0 and v0.9 directly over `a2ui-surface` AG-UI activity events with full protocol fidelity.
  - **`@tanstack/ai-standard-ui`**: add an opt-in Standard UI adapter (`standardUI({ adapter })`) wrapping `@standard_ui/ag-ui` and `@standard_ui/client` (0.7). A2UI data updates keep their path across turns.
  - **`@tanstack/ai-generative-ui`**: extend `A2uiSurfaceStore` to also read A2UI 1.0 (`@path`, inline `createSurface`, `tabs`, `min`/`max`, `variant`, `formatString`, `null` deletions, bound action context) without adding `@standard_ui/*` or `zod` dependencies.

### Patch Changes

- Updated dependencies [[`c5a31eb`](https://github.com/TanStack/ai/commit/c5a31eb62f51c368fdc9d609f49dbf97c20f26a5), [`687aabc`](https://github.com/TanStack/ai/commit/687aabc24e30c579713f13cdb178db95428e5667), [`7b7dc89`](https://github.com/TanStack/ai/commit/7b7dc892865191c21f3b80a1e5b404ba2addb987), [`b8ddd1c`](https://github.com/TanStack/ai/commit/b8ddd1ca462f82502c6288fed6bc211cf558d271), [`f27a6aa`](https://github.com/TanStack/ai/commit/f27a6aa1c61ded102549fc0544aa7871ec62dc53), [`b835085`](https://github.com/TanStack/ai/commit/b8350856d7961f311ff0f1a43c6f7d4fe457663e), [`3945afb`](https://github.com/TanStack/ai/commit/3945afb323664ba6676d8a022eda15b8280c0c47), [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98), [`07d1db3`](https://github.com/TanStack/ai/commit/07d1db332b04e271e04364874f5cb36a705f0418), [`19912ac`](https://github.com/TanStack/ai/commit/19912aca1df5006c0c12afcd2d32fb3af9ff3502), [`ab9f96c`](https://github.com/TanStack/ai/commit/ab9f96cd90fae45c73e7de369284f7a233530ee3), [`5e45218`](https://github.com/TanStack/ai/commit/5e4521811d21c4a02d982d7ce57dac7788859092), [`1601fcd`](https://github.com/TanStack/ai/commit/1601fcd6a8e1bd7fcc0ea98b448852f2c645dae4), [`179b6da`](https://github.com/TanStack/ai/commit/179b6dabe8c92371405c292de648585d89fb2dfb), [`d808481`](https://github.com/TanStack/ai/commit/d808481896f7fc5e5dfc2bceaaf26328bfe9292e), [`a555ae8`](https://github.com/TanStack/ai/commit/a555ae87c5b9aa80bee92520f7f452a4da0b9bee), [`40f3c67`](https://github.com/TanStack/ai/commit/40f3c6711133a30fe55bbd265075c12624584085), [`a244a07`](https://github.com/TanStack/ai/commit/a244a0763c606a3bcf2be31bcecbf08222a7fb1f), [`8b40380`](https://github.com/TanStack/ai/commit/8b40380cbfc709d94587e2594dbab5cfacd4ca26)]:
  - @tanstack/ai@1.15.0
