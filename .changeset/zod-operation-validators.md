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

`zod-schema.ts` now exports validators for each operation's parameters and JSON success response, next to its request body. `<OperationId>` is the `operationId` with its first letter capitalized:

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
