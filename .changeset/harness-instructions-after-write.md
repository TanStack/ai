---
'@tanstack/ai-harness': patch
---

`projectInstructions()` now adds the instruction files of a subfolder to the result of `write_file`, `edit_file`, and `patch`, as it did for `read_file`. A model that creates or changes a file in a folder it never read gets that folder's rules. Each file still reaches the model once per session.
