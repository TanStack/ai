---
'@tanstack/ai-harness': minor
---

`host.open` takes `secrets`, and `session.addSecrets` (also `ctx.session.addSecrets`) registers more secret values with the session redactor. `session.removeSecrets` (also `ctx.session.removeSecrets`) takes back a value you registered. A credential the session read stays scrubbed. The log, events, and model context scrub those values the same way as credentials the session reads. For workspace secrets, pass `resolveAllSecrets(workspace.secrets)`.
