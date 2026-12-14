---
'@tanstack/ai-harness': minor
---

`host.open` takes `secrets`, and `session.addSecrets` (also `ctx.session.addSecrets`) registers more secret values with the session redactor. `session.removeSecrets` (also `ctx.session.removeSecrets`) takes back a value you registered. A credential the session read stays scrubbed. The session scrubs those values from the log, the events, and the model context, the same way as credentials it reads. Both take a `SecretValues`: a string, an array of strings, or a record of strings. For workspace secrets, pass `resolveAllSecrets(workspace.secrets)`. TypeScript refuses the `createSecrets` object, whose fields are names, not values.
