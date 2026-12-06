const assert = require("node:assert/strict");
const z = require("zod");

const {
  adoptionForm,
  createPetsApi,
  isValidationError,
  parsePet,
  parsePetsPage,
} = require("./dist/usage.js");

const pet = {
  id: "0b0e4a5e-6a0c-4c1e-9f3b-2f6f0d5a7c11",
  name: "Rex",
  ownerEmail: "ada@example.test",
  status: "available",
};

const wirePet = { id: pet.id, name: pet.name, owner_email: pet.ownerEmail, status: pet.status };

// The validators are Zod 3 schemas and check the camelCase shapes.
assert.ok(adoptionForm.shape.pet instanceof z.ZodType);
assert.deepEqual(parsePet({ ...pet, parent: pet }), { ...pet, parent: pet });

const form = adoptionForm.safeParse({ pet: { name: "Rex", ownerEmail: "nope" }, notes: "" });
assert.equal(form.success, false);
assert.deepEqual(form.error.issues[0].path, ["pet", "ownerEmail"]);
assert.throws(() => parsePet({ ...pet, parent: { ...pet, status: "lost" } }), z.ZodError);

// Operation validators check the query parameters and the success response.
assert.deepEqual(parsePetsPage({ cursor: "c1" }, { data: [pet], nextCursor: null }), {
  query: { cursor: "c1" },
  page: { data: [pet], nextCursor: null },
});

assert.throws(() => parsePetsPage({ cursor: 1 }, { data: [] }), z.ZodError);
assert.throws(() => parsePetsPage({}, { data: [{ ...pet, status: "lost" }] }), z.ZodError);

const api = createPetsApi(async (request) =>
  request.method === "POST"
    ? Response.json(wirePet, { status: 201 })
    : Response.json({ data: [{ ...wirePet, id: "not-a-uuid" }] }),
);

const signal = new AbortController().signal;

async function main() {
  // The middleware checks the API's field names on the way out and on the way back.
  const created = await api.createPet
    .mutationOptions()
    .mutationFn({ body: { name: "Rex", ownerEmail: pet.ownerEmail } });

  assert.deepEqual(created, pet);

  const invalidRequest = await api.createPet
    .mutationOptions()
    .mutationFn({ body: { name: "", ownerEmail: pet.ownerEmail } })
    .catch((error) => error);

  assert.ok(isValidationError(invalidRequest));
  assert.equal(invalidRequest.direction, "request");
  assert.deepEqual(invalidRequest.issues[0].path, ["name"]);

  const invalidResponse = await api.listPets
    .queryOptions()
    .queryFn({ signal })
    .catch((error) => error);

  assert.ok(isValidationError(invalidResponse));
  assert.equal(invalidResponse.direction, "response");
  assert.deepEqual(invalidResponse.issues[0].path, ["data", 0, "id"]);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
