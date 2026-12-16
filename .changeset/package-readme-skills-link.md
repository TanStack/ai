---
'@tanstack/ai': patch
'@tanstack/ai-client': patch
'@tanstack/ai-devtools-core': patch
'@tanstack/ai-gemini': patch
'@tanstack/ai-ollama': patch
'@tanstack/ai-openai': patch
'@tanstack/ai-openrouter': patch
'@tanstack/ai-preact': patch
'@tanstack/ai-react': patch
'@tanstack/ai-vue': patch
'@tanstack/preact-ai-devtools': patch
'@tanstack/react-ai-devtools': patch
'@tanstack/solid-ai-devtools': patch
'@tanstack/svelte-ai-devtools': patch
---

Fix the Agent Skills link in the package READMEs. It pointed at a `skills` folder inside each package, which does not exist for most packages. It now points at the user-level skills in the repository root.
