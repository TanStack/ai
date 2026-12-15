---
'@tanstack/openai-base': minor
'@tanstack/ai-utils': minor
---

Tools with a discriminated union (`z.discriminatedUnion()`) in their input now stay `strict: true`. The union is sent as `anyOf` instead of `oneOf`, and strict-mode nulls are undone per variant, picked by the discriminator value. Before, these tools fell back to `strict: false`. A `oneOf` without a discriminator still falls back.
