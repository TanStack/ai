---
'@tanstack/ai': patch
---

Await an async validator in the `outputSchema` of a server tool. Before, the tool ran, but the model got the error "Schema validation returned a Promise" in place of the result.
