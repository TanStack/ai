---
'@tanstack/ai-react': patch
---

The chat UI kit from `@tanstack/ai-react/ui` no longer throws for a subagent card with no `subagentsComponents` entry. The card renders nothing and warns once in development, the same as a tool with no component. A saved thread with a renamed or removed agent now renders the rest of its parts.
