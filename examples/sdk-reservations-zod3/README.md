# @shipworthy/example-sdk-reservations-zod3

Example SDK for a package that uses Zod 3. It generates the same Reservations client and types as
[`sdk-reservations`](../sdk-reservations), with Zod 3 validators.

From the repository root, regenerate the files and run the example test:

```sh
bun run --cwd examples/sdk-reservations-zod3 generate
bun run --cwd examples/sdk-reservations-zod3 test
```

The `generate` script reads `../sdk-reservations/openapi/v1/openapi.json` and passes
`--zod-version 3`, so `src/generated/reservations/zod-schema.ts` holds plain Zod 3 schemas such as
`z.object({ ... })`. The package depends on `zod@3.23.8`.

```ts
import * as z from "zod";
import { ReservationGuest } from "@shipworthy/example-sdk-reservations-zod3/zod-schema";

const form = z.object({ guest: ReservationGuest, notes: z.string().max(500) });
```

Each operation also exports validators for its request body, parameters, and success response:

```ts
import {
  GetAvailabilityRequestQuerySchema,
  GetAvailabilityResponseSchema,
} from "@shipworthy/example-sdk-reservations-zod3/zod-schema";

const query = GetAvailabilityRequestQuerySchema.parse({ projectLocationIds: ["12"], guests: 2 });
const availability = GetAvailabilityResponseSchema.parse(response);
```

The script also passes `--camel-case`, `--wire-types`, and `--validation-middleware`. The
validators check the camelCase shapes in `types.ts`, and the exported `onRequestValidation` and
`onResponseValidation` middleware check the API's field names.
