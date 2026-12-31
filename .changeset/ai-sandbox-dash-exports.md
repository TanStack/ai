---
'@tanstack/ai-sandbox': patch
'@tanstack/ai-sandbox-local-process': patch
---

Fix parallel sandbox setup steps.

- The bootstrap shell now reads the single-quoted `export -p` output of dash and busybox ash. Exported variables were lost between setup steps when `sh` was one of these shells.
- The local-process sandbox now accepts a host path under its root, such as the output of `pwd`, as a path or `cwd`. Every parallel setup step failed with `spawn sh ENOENT`.
