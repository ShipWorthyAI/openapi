import { expect, it } from "vitest";
import * as z from "zod";
import {
  GetAvailabilityRequestQuerySchema,
  GetAvailabilityResponseSchema,
  GetReservationsResponseSchema,
  OpenApiValidationError,
  onRequestValidation,
  ProblemResponse,
  ReservationGuest,
} from "../src/generated/reservations/zod-schema.ts";

const guest = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.test",
  phone: "+1 555 0100",
};

it("exports Zod 3 schemas that compose with the app's own schemas", () => {
  expect(ReservationGuest).toBeInstanceOf(z.ZodType);
  expect(ReservationGuest.parse(guest)).toEqual(guest);

  const form = z.object({ guest: ReservationGuest, notes: z.string().max(10) });
  const result = form.safeParse({ guest: { ...guest, email: "nope" }, notes: "window" });

  expect(result.success ? [] : result.error.issues.map((issue) => issue.path)).toEqual([
    ["guest", "email"],
  ]);
});

it("reports the selected discriminator branch's issues", () => {
  const result = ProblemResponse.safeParse({
    type: "urn:example:reservations:provider-authentication-required",
    title: "Sign in",
    status: 401,
  });

  expect(result.success).toBe(false);

  expect(result.success ? [] : result.error.issues.map((issue) => issue.path)).toContainEqual([
    "authUrl",
  ]);
});

it("validates an operation's query parameters and success response", () => {
  const query = { projectLocationIds: ["12"], guests: 2 };
  expect(GetAvailabilityRequestQuerySchema.parse(query)).toEqual(query);
  expect(GetAvailabilityRequestQuerySchema.safeParse({ guests: 2 }).success).toBe(false);

  expect(
    GetAvailabilityRequestQuerySchema.safeParse({ projectLocationIds: ["12"], guests: 0 }).success,
  ).toBe(false);

  expect(GetAvailabilityResponseSchema.parse({ data: [] })).toEqual({ data: [] });
  expect(GetAvailabilityResponseSchema.safeParse({}).success).toBe(false);

  const page = { data: [], nextCursor: null };
  expect(GetReservationsResponseSchema.parse(page)).toEqual(page);
  expect(GetReservationsResponseSchema.safeParse({ nextCursor: 1 }).success).toBe(false);
});

it("validates request bodies with the API's field names", async () => {
  const send = (body: unknown) =>
    onRequestValidation({
      schemaPath: "/v1/holds",
      request: new Request("https://api.example.test/v1/holds", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });

  await expect(send({ slot_id: 1 })).rejects.toBeInstanceOf(OpenApiValidationError);

  await expect(send({ slot_id: 1 })).rejects.toThrow(
    /Invalid request body for POST \/v1\/holds\n✖ /,
  );
});
