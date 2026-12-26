---
'@tanstack/ai-memory': patch
---

Match words with accents and words in scripts such as Cyrillic in the lexical score of `inMemory()` and `redis()`. Before, the score split text at each non-ASCII letter, so recall in these languages did not find older memories.
