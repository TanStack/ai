---
'@tanstack/ai-skills': patch
---

Read the `allowed-tools` field of a `SKILL.md`, as the Agent Skills spec names it, into `allowedTools`. The tools can be split by spaces or commas, or be a YAML list. Before, only the key `allowedTools` was read, so the field was dropped with no message.
