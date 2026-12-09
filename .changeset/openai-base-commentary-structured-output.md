---
'@tanstack/openai-base': patch
---

Leave a GPT-5.x `commentary` message out of the structured output. A Responses answer can have a `commentary` message before the `final_answer` message, and the `commentary` text often holds a copy of the JSON. `chat({ outputSchema })`, `structuredOutputStream` and `structuredOutput` joined both texts, and the JSON parse failed. Now they use only the `final_answer` text. Normal chat (no `outputSchema`) keeps both messages.
