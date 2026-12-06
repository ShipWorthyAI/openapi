# @shipworthy/openapi-cli

## 1.3.0

### Minor Changes

- 92bc9ff: `zod-schema.ts` now exports validators for each operation's parameters and JSON success response, next to its request body. `<OperationId>` is the `operationId` with its first letter capitalized:

  - `<OperationId>RequestBodySchema`: the JSON request body.
  - `<OperationId>RequestPathSchema`, `RequestQuerySchema`, `RequestHeaderSchema`, `RequestCookieSchema`: an object of the parameters in that location, when the operation has any.
  - `<OperationId>ResponseSchema`: the JSON body of the 2xx response. Several success responses validate as any one of them.

  ```ts
  import {
    GetAvailabilityRequestQuerySchema,
    GetAvailabilityResponseSchema,
  } from "./generated/reservations/zod-schema";

  const query = GetAvailabilityRequestQuerySchema.parse({ projectLocationIds: ["12"], guests: 2 });
  const availability = GetAvailabilityResponseSchema.parse(data);
  ```

  Request bodies were exported as `<operationId>RequestBody`, such as `createReservationRequestBody`. That name still works as a deprecated alias of `<OperationId>RequestBodySchema`.

  Generation now reads every operation's parameter schemas and success response schemas, so a document that uses an unsupported keyword there, or has a component named like one of the new exports, fails generation where it passed before.

### Patch Changes

- Updated dependencies [92bc9ff]
  - @shipworthy/openapi-generator@1.3.0
  - @shipworthy/openapi-overlay@1.3.0
  - @shipworthy/openapi-parser@1.3.0
  - @shipworthy/openapi-standard-schema@1.3.0
  - @shipworthy/openapi-tanstack-query@1.3.0
  - @shipworthy/openapi-typescript@1.3.0
  - @shipworthy/openapi-validator@1.3.0
  - @shipworthy/openapi-zod@1.3.0

## 1.2.0

### Minor Changes

- c22b6d9: Add `--zod-version 3` to `openapi generate` (library option `zodVersion: 3`), for a package that uses Zod 3. `zod-schema.ts` then holds plain Zod 3 schemas such as `z.object({ ... })` instead of `z.compile(z.fromJSONSchema(...))`, with the same exports and types, and `--validation-middleware` works with it:

  ```sh
  openapi generate zod tanstack-query -i ./openapi.json -o ./src/generated/api --zod-version 3
  ```

  The `zod` peer dependency of `@shipworthy/openapi-zod` is now `^3.23.8 || 4.6.7`. The default is still Zod 4 output on `zod@4.6.7`. A file generated with `--zod-version 3` adds a `Zod: 3` line to its header, and its stamp covers the setting. String formats Zod 3 cannot check, such as `hostname`, fail generation.

  Zod 4 validators are also stricter in three cases they used to accept:

  - `patternProperties` with `additionalProperties: false` now rejects keys that match neither a property nor a pattern.
  - `patternProperties` with an `additionalProperties` schema now validates the remaining keys against that schema.
  - An array with `minItems` or `maxItems` and no `items` now enforces the bounds.

### Patch Changes

- Updated dependencies [c22b6d9]
  - @shipworthy/openapi-generator@1.2.0
  - @shipworthy/openapi-overlay@1.2.0
  - @shipworthy/openapi-parser@1.2.0
  - @shipworthy/openapi-standard-schema@1.2.0
  - @shipworthy/openapi-tanstack-query@1.2.0
  - @shipworthy/openapi-typescript@1.2.0
  - @shipworthy/openapi-validator@1.2.0
  - @shipworthy/openapi-zod@1.2.0

## 1.1.2

### Patch Changes

- 22701d4: Let an `onRequestInit` hook return `baseUrl` and `signal` with the request input, to send one request to another base URL or give it a timeout without rebuilding the `Request` in a custom `fetch`. Leaving either out keeps the client's or the caller's, so query cancellation still works. The client also reads `globalThis.fetch` for each request instead of when it is created, so a `fetch` replaced later, such as by MSW, is used without passing a `fetch` option.
- Updated dependencies [22701d4]
  - @shipworthy/openapi-generator@1.1.2
  - @shipworthy/openapi-overlay@1.1.2
  - @shipworthy/openapi-parser@1.1.2
  - @shipworthy/openapi-standard-schema@1.1.2
  - @shipworthy/openapi-tanstack-query@1.1.2
  - @shipworthy/openapi-typescript@1.1.2
  - @shipworthy/openapi-validator@1.1.2
  - @shipworthy/openapi-zod@1.1.2

## 1.1.1

### Patch Changes

- 0a3adaf: Publish TypeScript sources with source maps and declaration maps, so go-to-definition and stack traces resolve to the original code. All `@shipworthy/openapi-*` packages now share one version number.
- Updated dependencies [0a3adaf]
  - @shipworthy/openapi-generator@1.1.1
  - @shipworthy/openapi-overlay@1.1.1
  - @shipworthy/openapi-parser@1.1.1
  - @shipworthy/openapi-standard-schema@1.1.1
  - @shipworthy/openapi-tanstack-query@1.1.1
  - @shipworthy/openapi-typescript@1.1.1
  - @shipworthy/openapi-validator@1.1.1
  - @shipworthy/openapi-zod@1.1.1

## 1.1.0

### Minor Changes

- 04ce8af: Add `--overlay` and `--remove-unused-components` to `openapi generate`. The input is bundled, the overlay is applied, and code is generated from the result in one command, so an intermediate overlaid file is no longer needed:

  ```sh
  openapi generate typescript tanstack-query -i https://example.com/openapi.yaml --overlay ./openapi/api.overlay.yaml --remove-unused-components -o ./src/generated/api
  ```

  Overlay warnings go to stderr, as with `openapi overlay`. Stamps and `--check` use the overlaid document. `--remove-unused-components` without `--overlay` fails with a usage error. Stdin input works with `--overlay` too.

- e35e5a4: Add `--validation-middleware` to `openapi generate`. The `zod` and `standard-schema` plugins then also export openapi-fetch `onRequestValidation` and `onResponseValidation` middleware, used as `client.use({ onRequest: onRequestValidation, onResponse: onResponseValidation })`. They validate JSON request and response bodies against the OpenAPI document, by status code and media type, and throw `OpenApiValidationError` when a body does not match. Other plugins ignore the flag. With `--camel-case`, the middleware checks the API's field names. Bodies that only reference a component reuse that component's export. The library option is `validationMiddleware: true`.

  The standard-schema generator now rewrites `not: { anyOf: [{ required: ["key"] }, …] }` into forbidden keys instead of failing. With `camelCase`, it drops object-valued `default`, `example`, and `examples` annotations, which kept the API's field names and made the generated module fail to type-check.

  `createApiClient` from `@shipworthy/openapi-tanstack-query` no longer takes `authToken`, and its options, including `baseUrl`, are optional. The `AuthToken` and `AuthTokenProvider` types are removed. Set the `Authorization` header in an `onRequest` middleware instead:

  ```ts
  client.use({
    async onRequest({ request }) {
      const token = await getAccessToken();
      if (token) request.headers.set("Authorization", `Bearer ${token}`);
    },
  });
  ```

### Patch Changes

- Updated dependencies [e35e5a4]
  - @shipworthy/openapi-zod@1.1.0
  - @shipworthy/openapi-standard-schema@1.1.0
  - @shipworthy/openapi-tanstack-query@1.1.0

## 1.0.2

### Patch Changes

- 85e362a: Run case mapping as the innermost fetch middleware, so `onRequestInit` and `onResult` hooks added with `client.use` or per request work with app-facing camelCase names instead of the API's. `onResult` also receives `attempt` and `retry({ headers })`: return the retried result to replace the call's `data`, `error` and `response`, for example to sign in and resend a request without reading the raw response in a custom `fetch`.
- Updated dependencies [85e362a]
  - @shipworthy/openapi-generator@1.0.2
  - @shipworthy/openapi-overlay@1.0.2
  - @shipworthy/openapi-parser@1.0.2
  - @shipworthy/openapi-standard-schema@1.0.2
  - @shipworthy/openapi-tanstack-query@1.0.2
  - @shipworthy/openapi-typescript@1.0.2
  - @shipworthy/openapi-validator@1.0.2
  - @shipworthy/openapi-zod@1.0.2

## 1.0.1

### Patch Changes

- 074a105: Fix `--camel-case` responses that came back still snake_case when the parsed JSON body was a plain object from another JavaScript realm, such as `response.json()` under Jest with Node's global `fetch` (for example MSW `HttpResponse.json(...)` mocks). Plain objects from any realm are now converted, while `Date`, `Map` and class instances are still left untouched.
- Updated dependencies [074a105]
  - @shipworthy/openapi-generator@1.0.1
  - @shipworthy/openapi-overlay@1.0.1
  - @shipworthy/openapi-parser@1.0.1
  - @shipworthy/openapi-standard-schema@1.0.1
  - @shipworthy/openapi-tanstack-query@1.0.1
  - @shipworthy/openapi-typescript@1.0.1
  - @shipworthy/openapi-validator@1.0.1
  - @shipworthy/openapi-zod@1.0.1

## 1.0.0

### Major Changes

- 7efedf7: First stable release.

  **One `generate` command for every plugin.** `openapi generate <plugins...> -i <input> -o <dir>` runs several generators at once, for example `openapi generate zod tanstack-query -i ./openapi.json -o src/generated/reservations --camel-case --wire-types`. This replaces the per-plugin `openapi generate <plugin> <input>` subcommands and is a breaking change to the CLI: the input moves to `-i`, `-o` is always a directory with fixed file names (`types.ts`, `client.ts`, `zod-schema.ts`, `standard-schema.ts`, `wire-types.ts`), `--name` defaults to the output directory name, `--check` covers every generated file, and `--force` with the `types.ts` stamp cache is removed. Plugins run in any order against a document that is loaded once, and nothing is written if any generator fails.

  **camelCase generation.** `--camel-case` generates camelCase fields for snake_case APIs in every generator: TypeScript types, a TanStack Query client that converts requests and responses from the schema, and Zod and Standard Schema validators that use the same camelCase fields as `types.ts`. `--wire-types` also writes the API-cased types.

  **Zod validators for discriminated schemas.** Generate Zod validators from discriminated OpenAPI 3.1 schemas, report the selected branch's validation issues, resolve Zod from the output package, and emit a discriminator helper that type-checks in strict mode.

  **Library APIs.** Add `loadService` and `runPlugin` to `@shipworthy/openapi-generator` so one loaded document can feed several generators, add `camelCaseSchema` to `@shipworthy/openapi-transformer`, and stop the TypeScript generator from modifying the model it is given. Effect and its Node platform packages are pinned to the validated 4.0.0 set across published packages.

### Patch Changes

- Updated dependencies [7efedf7]
  - @shipworthy/openapi-generator@1.0.0
  - @shipworthy/openapi-parser@1.0.0
  - @shipworthy/openapi-standard-schema@1.0.0
  - @shipworthy/openapi-tanstack-query@1.0.0
  - @shipworthy/openapi-typescript@1.0.0
  - @shipworthy/openapi-validator@1.0.0
  - @shipworthy/openapi-zod@1.0.0
  - @shipworthy/openapi-overlay@1.0.0
