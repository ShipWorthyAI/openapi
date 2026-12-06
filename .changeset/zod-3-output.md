---
"@shipworthy/openapi-cli": minor
"@shipworthy/openapi-fetch": minor
"@shipworthy/openapi-generator": minor
"@shipworthy/openapi-overlay": minor
"@shipworthy/openapi-parser": minor
"@shipworthy/openapi-react-query": minor
"@shipworthy/openapi-standard-schema": minor
"@shipworthy/openapi-tanstack-query": minor
"@shipworthy/openapi-transformer": minor
"@shipworthy/openapi-typescript": minor
"@shipworthy/openapi-validator": minor
"@shipworthy/openapi-zod": minor
---

Add `--zod-version 3` to `openapi generate` (library option `zodVersion: 3`), for a package that uses Zod 3. `zod-schema.ts` then holds plain Zod 3 schemas such as `z.object({ ... })` instead of `z.compile(z.fromJSONSchema(...))`, with the same exports and types, and `--validation-middleware` works with it:

```sh
openapi generate zod tanstack-query -i ./openapi.json -o ./src/generated/api --zod-version 3
```

The `zod` peer dependency of `@shipworthy/openapi-zod` is now `^3.23.8 || 4.6.7`. The default is still Zod 4 output on `zod@4.6.7`. A file generated with `--zod-version 3` adds a `Zod: 3` line to its header, and its stamp covers the setting. String formats Zod 3 cannot check, such as `hostname`, fail generation.

Zod 4 validators are also stricter in three cases they used to accept:

- `patternProperties` with `additionalProperties: false` now rejects keys that match neither a property nor a pattern.
- `patternProperties` with an `additionalProperties` schema now validates the remaining keys against that schema.
- An array with `minItems` or `maxItems` and no `items` now enforces the bounds.
