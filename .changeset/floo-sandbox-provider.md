---
'@tanstack/ai-sandbox-floo': minor
---

Add `@tanstack/ai-sandbox-floo`, a Floo sandbox provider for TanStack AI. It implements the uniform `SandboxHandle` on the Floo sandbox REST API with no SDK dependency: `flooSandbox()` creates, resumes and terminates isolated Floo cloud sandboxes, with exec, an exec-backed filesystem plus native text file writes, create-time and per-command env, and `block_network` on a deny network policy. Ports, background processes, snapshots and fork are reported as unsupported in its capabilities.
