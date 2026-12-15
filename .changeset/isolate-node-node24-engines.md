---
'@tanstack/ai-isolate-node': patch
---

Declare the correct Node.js support for the isolated-vm 7 dependency: `engines.node` is now `>=24`, and the README documents Node.js 24 and 26 support, the shipped prebuilt binaries, and that `--no-node-snapshot` is no longer needed. The package already could not run on Node.js 22, because isolated-vm 7 requires Node.js 24 or later.
