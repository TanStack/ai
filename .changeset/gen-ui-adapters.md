---
'@tanstack/ai': minor
'@tanstack/ai-client': minor
'@tanstack/ai-react': minor
'@tanstack/ai-a2ui': minor
'@tanstack/ai-standard-ui': minor
'@tanstack/ai-generative-ui': minor
---

Separate Generative UI core primitives from protocol adapters:

- **`@tanstack/ai`**, **`@tanstack/ai-client`**, **`@tanstack/ai-react`**: add format-agnostic `genUI({ adapter })`, `defineGenUIAdapter()`, `genUiSurfaces({ adapter, messages })`, and `useGenUi({ adapter, messages })`.
- **`@tanstack/ai-a2ui`**: add a first-class, native A2UI adapter (`a2ui()`) supporting A2UI 1.0 and v0.9 directly over `a2ui-surface` AG-UI activity events with full protocol fidelity.
- **`@tanstack/ai-standard-ui`**: add an opt-in Standard UI adapter (`standardUI({ adapter })`) wrapping `@standard_ui/ag-ui` and `@standard_ui/client`.
- **`@tanstack/ai-generative-ui`**: extend `A2uiSurfaceStore` to also read A2UI 1.0 (`@path`, inline `createSurface`, `tabs`, `min`/`max`, `variant`, `formatString`, `null` deletions, bound action context) without adding `@standard_ui/*` or `zod` dependencies.
