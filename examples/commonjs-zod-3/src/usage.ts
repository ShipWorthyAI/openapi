import * as z from "zod";
import { createPetsApiClient, createPetsApiQueryUtils } from "./generated/pets/client";
import type { components } from "./generated/pets/types";
import {
  ListPetsRequestQuerySchema,
  ListPetsResponseSchema,
  NewPet,
  OpenApiValidationError,
  onRequestValidation,
  onResponseValidation,
  Pet,
} from "./generated/pets/zod-schema";

/** A generated validator composes with the app's own Zod 3 schemas. */
export const adoptionForm = z.object({ pet: NewPet, notes: z.string().max(500) });

export type AdoptionForm = z.infer<typeof adoptionForm>;

/** Validators return the generated camelCase types. */
export function parsePet(value: unknown): components["schemas"]["Pet"] {
  return Pet.parse(value);
}

/** Each operation exports validators for its parameters and its success response. */
export function parsePetsPage(query: unknown, response: unknown) {
  return {
    query: ListPetsRequestQuerySchema.parse(query),
    page: ListPetsResponseSchema.parse(response),
  };
}

/** A client that validates request and response bodies with the API's field names. */
export function createPetsApi(fetch: (request: Request) => Promise<Response>) {
  const client = createPetsApiClient({ baseUrl: "https://api.test", fetch });
  client.use({ onRequest: onRequestValidation, onResponse: onResponseValidation });
  return createPetsApiQueryUtils(client);
}

export function isValidationError(error: unknown): error is OpenApiValidationError {
  return error instanceof OpenApiValidationError;
}
