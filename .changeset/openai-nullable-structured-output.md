---
'@tanstack/openai-base': patch
---

Fix `.nullable()` objects, lists and discriminated unions with an optional field inside in `chat({ outputSchema })`. Validation failed with "expected string, received null", or a discriminated union threw "oneOf is not supported" before the request. The nulls that strict mode adds are now removed inside a nullable value, and its real nulls stay. A nullable record is now sent as a key/value list, like other records. A schema that also has a `$ref`, or a union of several objects without a discriminator, works as before. Tool inputs with a nullable value like these now go out with `strict: true`. A tool that uses `uniqueItems` or `patternProperties` now goes out with `strict: false`, because strict mode does not support them.
