---
'@tanstack/ai-sandbox-kosa8': minor
---

Run agent code in kosa8 sandboxes.

Each sandbox is a microVM with its own kernel, and its outbound traffic is
filtered on the host rather than inside the guest, so a command that tries
to reach a host outside `egress.allow` is refused where the agent cannot
undo it. `kosa8Sandbox()` reads `KOSA8_API_KEY`; `egress`, `template`, `size`,
`image`, `docker`, `region`, `sleepAfterS` and `ttlS` are optional.
