---
'@tanstack/ai-grok': patch
---

`grok-imagine-image-2.0` now accepts the `21:9` and `5:2` aspect ratios, the `1.5k` resolution, and `quality: 'auto'`. Before, `generateImage()` rejected these sizes before it sent the request, and the types rejected `quality: 'auto'`. The documented default of `quality` is now `'auto'`, as in the xAI API. `grok-imagine-image` and `grok-imagine-image-quality` take the same sizes as before.
