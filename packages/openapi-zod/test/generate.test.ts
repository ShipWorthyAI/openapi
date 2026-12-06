import { decode } from "@shipworthy/openapi-transformer";
import { NodeServices } from "@effect/platform-node";
import { generate, ModuleLoader } from "@shipworthy/openapi-generator";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { astToString, typescript } from "@shipworthy/openapi-typescript";
import { operationRoutes, zod, zodSources, ZodGenerationError, type ZodSource } from "../src/index";
import createClient from "@shipworthy/openapi-fetch";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { ZodIssue } from "zod";

const peerZod: string = createRequire(import.meta.url)("../package.json").peerDependencies.zod;

// The peer range lists one alternative per supported major, such as `^3.23.8 || 4.6.7`.
const requiredZod =
  peerZod
    .split("||")
    .map((alternative) => alternative.trim())
    .find((alternative) => alternative.startsWith("4.")) ?? "";

const requiredZodPattern = requiredZod.replaceAll(".", "\\.");

const document = {
  openapi: "3.1.0",
  info: { title: "Fixture", version: "1" },
  paths: {
    "/items/{id}": {
      post: {
        operationId: "updateItem",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                allOf: [
                  { $ref: "#/components/schemas/Item" },
                  {
                    type: "object",
                    properties: { note: { type: "string", description: "Optional note" } },
                  },
                ],
              },
            },
          },
        },
        responses: { "204": { description: "Updated" } },
      },
    },
    "/items": {
      post: {
        operationId: "createItem",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name"],
                properties: { name: { type: "string", minLength: 1 } },
              },
            },
          },
        },
        responses: { "201": { description: "Created" } },
      },
    },
  },
  components: {
    schemas: {
      Item: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", minLength: 1, description: "Display name" },
          email: { type: "string", format: "email" },
          count: { type: "integer", minimum: 0, default: 1 },
        },
      },
    },
  },
};

function sourceFor(schema: Parameters<typeof decode>[0]) {
  const generated = zod.generate(Effect.runSync(decode(schema)), {});
  if (!Effect.isEffect(generated)) return generated;
  return Effect.runSync(generated);
}

async function generateZodSources(source: URL) {
  return Effect.runPromise(
    generate({ specifier: "@shipworthy/openapi-zod", exportName: "zod", source }).pipe(
      Effect.provideService(ModuleLoader, { load: () => import("../src/index.ts") }),
      Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
    ),
  ) as Promise<ZodSource>;
}

async function loadGenerated(source: ZodSource) {
  const directory = await mkdtemp(resolve(import.meta.dirname, ".generation-"));
  await writeFile(resolve(directory, "schema.ts"), source);
  const schemas = await import(pathToFileURL(resolve(directory, "schema.ts")).href);

  return {
    schemas,
    async dispose() {
      await rm(directory, { recursive: true, force: true });
    },
  };
}

void test("component schemas and JSON request bodies parse with Zod", async () => {
  const source = sourceFor(document);
  assert.doesNotMatch(source, /"default"/);

  assert.match(source, /export const Item = z\.compile\(z\.fromJSONSchema\(definitions\.Item\)\)/);

  assert.match(source, /export const updateItemRequestBody/);
  assert.match(source, /#\/\$defs\/Item/);
  assert.match(source, /import type \{ components, operations \} from "\.\/types";/);
  assert.match(source, /as z\.ZodType<components\["schemas"\]\["Item"\]>;/);

  assert.match(
    source,
    /as z\.ZodType<NonNullable<operations\["updateItem"\]\["requestBody"\]>\["content"\]\["application\/json"\]>;/,
  );

  const generated = await loadGenerated(source);

  try {
    assert.deepEqual(generated.schemas.Item.parse({ name: "Hotel" }), { name: "Hotel" });

    assert.deepEqual(
      generated.schemas.Item.parse({ name: "Hotel", email: "desk@hotel.test", count: 2 }),
      {
        name: "Hotel",
        email: "desk@hotel.test",
        count: 2,
      },
    );

    assert.throws(() => generated.schemas.Item.parse({ name: "" }));
    assert.throws(() => generated.schemas.Item.parse({ name: "Hotel", email: "not-an-email" }));
    assert.throws(() => generated.schemas.Item.parse({ name: "Hotel", count: 1.5 }));

    assert.deepEqual(
      generated.schemas.updateItemRequestBody.parse({ name: "Hotel", note: "late" }),
      {
        name: "Hotel",
        note: "late",
      },
    );

    assert.throws(() => generated.schemas.updateItemRequestBody.parse({ note: "late" }));

    assert.deepEqual(generated.schemas.createItemRequestBody.parse({ name: "Hotel" }), {
      name: "Hotel",
    });
  } finally {
    await generated.dispose();
  }
});

void test("required-only allOf branches keep the inherited property", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Named: {
          allOf: [
            { type: "object", properties: { name: { type: "string" } } },
            { required: ["name"] },
          ],
        },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.Named.parse({ name: "Hotel" }), { name: "Hotel" });
    assert.throws(() => generated.schemas.Named.parse({}));
  } finally {
    await generated.dispose();
  }
});

void test("not anyOf required forbids those keys", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Public: {
          allOf: [
            {
              type: "object",
              properties: {
                name: { type: "string" },
                secret: { type: "string" },
              },
            },
            { not: { anyOf: [{ required: ["secret"] }] } },
          ],
        },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.Public.parse({ name: "Hotel" }), { name: "Hotel" });
    assert.throws(() => generated.schemas.Public.parse({ name: "Hotel", secret: "nope" }));
  } finally {
    await generated.dispose();
  }
});

void test("patternProperties with additionalProperties false rejects the remaining keys", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Headers: {
          type: "object",
          properties: { id: { type: "string" } },
          patternProperties: { "^x-": { type: "string" } },
          additionalProperties: false,
        },
        Closed: {
          type: "object",
          properties: { id: { type: "string" } },
          additionalProperties: false,
        },
      },
    },
  };

  const source = sourceFor(schema);
  // Only the patternProperties schema keeps the boolean, so other output is unchanged.
  assert.equal(source.match(/"additionalProperties": false/g)?.length, 1);
  const generated = await loadGenerated(source);

  try {
    assert.deepEqual(generated.schemas.Headers.parse({ id: "1", "x-trace": "t" }), {
      id: "1",
      "x-trace": "t",
    });

    assert.throws(() => generated.schemas.Headers.parse({ id: "1", "x-trace": 1 }));
    assert.throws(() => generated.schemas.Headers.parse({ id: "1", other: "o" }));
    assert.throws(() => generated.schemas.Closed.parse({ id: "1", other: "o" }));
  } finally {
    await generated.dispose();
  }
});

void test("patternProperties with an additionalProperties schema validates the remaining keys", async () => {
  const schemas = (patternProperties: Record<string, unknown>) => ({
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Headers: {
          type: "object",
          properties: { id: { type: "string" }, "a.b": { type: "string" } },
          patternProperties,
          additionalProperties: { type: "integer" },
        },
      },
    },
  });

  const generated = await loadGenerated(
    sourceFor(schemas({ "^x-": { type: "string" }, _at$: { type: "boolean" } })),
  );

  try {
    const value = { id: "1", "a.b": "c", "x-trace": "t", created_at: true, count: 2 };
    assert.deepEqual(generated.schemas.Headers.parse(value), value);
    assert.throws(() => generated.schemas.Headers.parse({ other: "o" }));
    // A declared property is not an additional one, but a key that only resembles it is.
    assert.throws(() => generated.schemas.Headers.parse({ aXb: "c" }));
    assert.throws(() => generated.schemas.Headers.parse({ "x-trace": 1 }));
    assert.throws(() => generated.schemas.Headers.parse({ created_at: 1 }));
  } finally {
    await generated.dispose();
  }

  assert.throws(
    () => sourceFor(schemas({ "^x-": { type: "string" }, "^(a)\\1$": { type: "string" } })),
    /Headers: additionalProperties next to patternProperties with a backreference is not supported/,
  );
});

void test("an array without items keeps minItems and maxItems", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Bounded: { type: "array", minItems: 2, maxItems: 3 },
        Nullable: { type: ["array", "null"], minItems: 1 },
        Loose: { type: "array" },
      },
    },
  };

  const source = sourceFor(schema);
  // An array without bounds is emitted as before.
  assert.match(source, /"Loose": \{\n {4}"type": "array"\n {2}\}/);
  const generated = await loadGenerated(source);

  try {
    assert.deepEqual(generated.schemas.Bounded.parse([1, "a"]), [1, "a"]);
    assert.throws(() => generated.schemas.Bounded.parse([1]));
    assert.throws(() => generated.schemas.Bounded.parse([1, 2, 3, 4]));
    assert.equal(generated.schemas.Nullable.parse(null), null);
    assert.deepEqual(generated.schemas.Nullable.parse([1]), [1]);
    assert.throws(() => generated.schemas.Nullable.parse([]));
    assert.deepEqual(generated.schemas.Loose.parse([]), []);
  } finally {
    await generated.dispose();
  }
});

void test("referenced path items still produce request body validators", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: { "/ready": { $ref: "#/components/pathItems/Ready" } },
    components: {
      pathItems: {
        Ready: {
          post: {
            operationId: "ready",
            requestBody: {
              required: true,
              content: { "application/json": { schema: { type: "string", minLength: 1 } } },
            },
            responses: { "204": { description: "OK" } },
          },
        },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.equal(generated.schemas.readyRequestBody.parse("ok"), "ok");
    assert.throws(() => generated.schemas.readyRequestBody.parse(""));
  } finally {
    await generated.dispose();
  }
});

void test("dependentRequired requires the dependencies only when the trigger is present", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Payment: {
          type: "object",
          dependentRequired: { payment_source_id: ["hold_id"] },
          properties: { hold_id: { type: "string" }, payment_source_id: { type: "string" } },
        },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.Payment.parse({}), {});
    assert.deepEqual(generated.schemas.Payment.parse({ hold_id: "h" }), { hold_id: "h" });

    assert.deepEqual(generated.schemas.Payment.parse({ hold_id: "h", payment_source_id: "p" }), {
      hold_id: "h",
      payment_source_id: "p",
    });

    assert.throws(() => generated.schemas.Payment.parse({ payment_source_id: "p" }));
  } finally {
    await generated.dispose();
  }
});

void test("discriminator mapping makes overlapping oneOf branches exclusive", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        ProblemResponse: {
          oneOf: [
            { $ref: "#/components/schemas/ProblemInvalidInput" },
            { $ref: "#/components/schemas/ProblemProviderAuthenticationRequired" },
            { $ref: "#/components/schemas/ProblemOther" },
          ],
          discriminator: {
            propertyName: "type",
            mapping: {
              "urn:x:invalid-input": "#/components/schemas/ProblemInvalidInput",
              "urn:x:provider-authentication-required":
                "#/components/schemas/ProblemProviderAuthenticationRequired",
              "urn:x:not-found": "#/components/schemas/ProblemOther",
              "urn:x:conflict": "#/components/schemas/ProblemOther",
            },
          },
        },
        Problem: {
          type: "object",
          required: ["type", "status"],
          properties: { type: { type: "string" }, status: { type: "integer" } },
        },
        ProblemInvalidInput: {
          allOf: [
            { $ref: "#/components/schemas/Problem" },
            {
              type: "object",
              required: ["type"],
              properties: {
                type: { type: "string", enum: ["urn:x:invalid-input"] },
                errors: { type: "array", items: { type: "object" } },
              },
            },
          ],
        },
        ProblemProviderAuthenticationRequired: {
          allOf: [
            { $ref: "#/components/schemas/Problem" },
            {
              type: "object",
              required: ["type", "auth_url"],
              properties: {
                type: { type: "string", enum: ["urn:x:provider-authentication-required"] },
                auth_url: { type: "string", format: "uri" },
              },
            },
          ],
        },
        ProblemOther: {
          allOf: [
            { $ref: "#/components/schemas/Problem" },
            { type: "object", additionalProperties: true },
          ],
        },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    const response = generated.schemas.ProblemResponse;

    assert.deepEqual(response.parse({ type: "urn:x:invalid-input", status: 400, errors: [{}] }), {
      type: "urn:x:invalid-input",
      status: 400,
      errors: [{}],
    });

    assert.deepEqual(
      response.parse({
        type: "urn:x:provider-authentication-required",
        status: 401,
        auth_url: "https://example.com/login",
      }),
      {
        type: "urn:x:provider-authentication-required",
        status: 401,
        auth_url: "https://example.com/login",
      },
    );

    assert.deepEqual(response.parse({ type: "urn:x:not-found", status: 404 }), {
      type: "urn:x:not-found",
      status: 404,
    });

    assert.deepEqual(response.parse({ type: "urn:x:conflict", status: 409 }), {
      type: "urn:x:conflict",
      status: 409,
    });

    assert.throws(() => response.parse({ type: "urn:x:unknown", status: 500 }));

    const missingAuthUrl = response.safeParse({
      type: "urn:x:provider-authentication-required",
      status: 401,
    });

    assert.equal(missingAuthUrl.success, false);
    if (!missingAuthUrl.success)
      assert.deepEqual(
        missingAuthUrl.error.issues.map((issue: ZodIssue) => issue.path),
        [["auth_url"]],
      );

    const invalidErrors = response.safeParse({
      type: "urn:x:invalid-input",
      status: 400,
      errors: [1],
    });

    assert.equal(invalidErrors.success, false);
    if (!invalidErrors.success)
      assert.deepEqual(
        invalidErrors.error.issues.map((issue: ZodIssue) => issue.path),
        [["errors", 0]],
      );

    assert.throws(() =>
      generated.schemas.ProblemOther.parse({ type: "urn:x:invalid-input", status: 400 }),
    );
  } finally {
    await generated.dispose();
  }
});

/** snake_case fields, a mapped `oneOf` discriminator over `allOf` branches, and a JSON body. */
const discriminatedPets = {
  openapi: "3.1.0",
  info: { title: "Pets", version: "1" },
  paths: {
    "/pets": {
      post: {
        operationId: "createPet",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } },
        },
        responses: {
          "200": {
            description: "OK",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Pet: {
        oneOf: [{ $ref: "#/components/schemas/Cat" }, { $ref: "#/components/schemas/Dog" }],
        discriminator: {
          propertyName: "pet_type",
          mapping: { cat: "#/components/schemas/Cat", dog: "#/components/schemas/Dog" },
        },
      },
      PetBase: {
        type: "object",
        required: ["pet_type"],
        properties: { pet_type: { type: "string" }, pet_name: { type: "string" } },
      },
      Cat: {
        allOf: [
          { $ref: "#/components/schemas/PetBase" },
          { type: "object", properties: { whisker_count: { type: "integer" } } },
        ],
      },
      Dog: {
        type: "object",
        required: ["pet_type"],
        properties: { pet_type: { type: "string" }, bark_volume: { type: "integer" } },
      },
    },
  },
};

void test("generation does not modify the model it is given", async () => {
  const model = Effect.runSync(decode(discriminatedPets));
  const snapshot = structuredClone(model);

  for (const camelCase of [false, true]) {
    const generated = zod.generate(model, { camelCase });
    if (Effect.isEffect(generated)) await Effect.runPromise(generated);
  }

  assert.deepStrictEqual(model, snapshot);
});

void test("generation falls back to its own Zod when output has no installed package", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "openapi-zod-resolution-"));

  try {
    const spec = resolve(directory, "openapi.json");
    const output = resolve(directory, "out/zod-schema.ts");
    await writeFile(spec, JSON.stringify(document));

    execFileSync(
      process.execPath,
      [
        resolve(import.meta.dirname, "../../openapi-cli/src/bin.ts"),
        "generate",
        "zod",
        "-i",
        spec,
        "-o",
        resolve(directory, "out"),
      ],
      { cwd: resolve(import.meta.dirname, "../../.."), encoding: "utf8" },
    );

    assert.match(readFileSync(output, "utf8"), /export const Item/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("generation resolves Zod from the output package before the generator", async () => {
  const directory = await mkdtemp(resolve(import.meta.dirname, ".resolution-"));
  const generator = resolve(directory, "generator");
  const output = resolve(directory, "sdk");
  const outputPath = resolve(output, "validators.ts");
  const wrongOutput = resolve(directory, "sdk-wrong");
  const wrongOutputPath = resolve(wrongOutput, "validators.ts");
  const realZod = dirname(createRequire(import.meta.url).resolve("zod/package.json"));

  try {
    await cp(resolve(import.meta.dirname, "../src"), resolve(generator, "src"), {
      recursive: true,
    });

    await cp(resolve(import.meta.dirname, "../package.json"), resolve(generator, "package.json"));
    await mkdir(resolve(generator, "node_modules/zod"), { recursive: true });
    await mkdir(resolve(output, "node_modules"), { recursive: true });
    await mkdir(resolve(wrongOutput, "node_modules/zod"), { recursive: true });

    await writeFile(
      resolve(generator, "node_modules/zod/package.json"),
      JSON.stringify({ name: "zod", version: "3.25.76", main: "index.cjs" }),
    );

    await writeFile(resolve(generator, "node_modules/zod/index.cjs"), "module.exports = {};\n");
    await symlink(realZod, resolve(output, "node_modules/zod"));

    await writeFile(
      resolve(wrongOutput, "node_modules/zod/package.json"),
      JSON.stringify({ name: "zod", version: "3.25.76", main: "index.cjs" }),
    );

    await writeFile(resolve(wrongOutput, "node_modules/zod/index.cjs"), "module.exports = {};\n");

    const copied: typeof import("../src/index.ts") = await import(
      pathToFileURL(resolve(generator, "src/index.ts")).href
    );

    const model = Effect.runSync(decode(document));
    const generated = copied.zod.generate(model, { outputPath });
    const source = Effect.isEffect(generated) ? Effect.runSync(generated) : generated;
    assert.match(source, /export const Item =/);

    const wrong = copied.zod.generate(model, { outputPath: wrongOutputPath });
    assert(Effect.isEffect(wrong));

    assert.throws(
      () => Effect.runSync(wrong),
      new RegExp(
        String.raw`#: Found zod@3\.25\.76 at .*sdk-wrong\/node_modules\/zod\/package\.json \(resolved from .*validators\.ts\); require zod@` +
          requiredZodPattern,
      ),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("an import-only Zod at the output location cannot be bypassed", async () => {
  const directory = await mkdtemp(resolve(import.meta.dirname, ".resolution-"));
  const outputPath = resolve(directory, "sdk/validators.ts");
  const packageDirectory = resolve(directory, "sdk/node_modules/zod");

  try {
    await mkdir(packageDirectory, { recursive: true });

    await writeFile(
      resolve(packageDirectory, "package.json"),
      JSON.stringify({
        name: "zod",
        version: "3.25.76",
        type: "module",
        exports: { ".": { import: "./index.js" } },
      }),
    );

    await writeFile(resolve(packageDirectory, "index.js"), "export const marker = 123;\n");

    const generated = zod.generate(Effect.runSync(decode(document)), { outputPath });
    assert(Effect.isEffect(generated));

    assert.throws(
      () => Effect.runSync(generated),
      new RegExp(
        String.raw`#: Found zod@3\.25\.76 at .*sdk\/node_modules\/zod\/package\.json .*require zod@` +
          requiredZodPattern,
      ),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("a malformed Zod import entry fails in the typed error channel", async () => {
  const directory = await mkdtemp(resolve(import.meta.dirname, ".resolution-"));
  const outputPath = resolve(directory, "sdk/validators.ts");
  const packageDirectory = resolve(directory, "sdk/node_modules/zod");

  try {
    await mkdir(packageDirectory, { recursive: true });

    await writeFile(
      resolve(packageDirectory, "package.json"),
      JSON.stringify({
        name: "zod",
        version: requiredZod,
        type: "module",
        exports: { ".": { import: "./%2F" } },
      }),
    );

    const generated = zod.generate(Effect.runSync(decode(document)), { outputPath });
    assert(Effect.isEffect(generated));
    const error = Effect.runSync(Effect.flip(generated));
    assert.equal(error._tag, "ZodGenerationError");
    assert.match(error.message, /^#: Cannot resolve zod import entry/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("discriminator infers ref names without mapping and constrains anyOf", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Result: {
          anyOf: [{ $ref: "#/components/schemas/Good" }, { $ref: "#/components/schemas/Other" }],
          discriminator: { propertyName: "kind" },
        },
        Good: { type: "object", required: ["value"], properties: { value: { type: "integer" } } },
        Other: { type: "object", additionalProperties: true },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.Result.parse({ kind: "Good", value: 1 }), {
      kind: "Good",
      value: 1,
    });

    assert.deepEqual(generated.schemas.Result.parse({ kind: "Other", value: "anything" }), {
      kind: "Other",
      value: "anything",
    });

    assert.throws(() => generated.schemas.Result.parse({ kind: "Unknown", value: 1 }));
    assert.throws(() => generated.schemas.Result.parse({ kind: "Good", value: "wrong" }));
  } finally {
    await generated.dispose();
  }
});

void test("inline request discriminators constrain exported component validators", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {
      "/events": {
        post: {
          operationId: "createEvent",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  oneOf: [
                    { $ref: "#/components/schemas/Good" },
                    { $ref: "#/components/schemas/Other" },
                  ],
                  discriminator: {
                    propertyName: "kind",
                    mapping: {
                      good: "#/components/schemas/Good",
                      other: "#/components/schemas/Other",
                    },
                  },
                },
              },
            },
          },
          responses: { "204": { description: "OK" } },
        },
      },
    },
    components: {
      schemas: {
        Good: {
          type: "object",
          required: ["value"],
          properties: { value: { type: "integer" } },
        },
        Other: { type: "object", additionalProperties: true },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.Good.parse({ kind: "good", value: 1 }), {
      kind: "good",
      value: 1,
    });

    assert.throws(() => generated.schemas.Good.parse({ value: 1 }));
    assert.throws(() => generated.schemas.Good.parse({ kind: "other", value: 1 }));
    assert.throws(() => generated.schemas.Other.parse({ kind: "good", value: 1 }));

    assert.deepEqual(generated.schemas.createEventRequestBody.parse({ kind: "good", value: 1 }), {
      kind: "good",
      value: 1,
    });
  } finally {
    await generated.dispose();
  }
});

void test("a component reused by discriminated unions accepts each mapped value", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        First: {
          oneOf: [{ $ref: "#/components/schemas/Shared" }],
          discriminator: {
            propertyName: "kind",
            mapping: { first: "#/components/schemas/Shared" },
          },
        },
        Second: {
          oneOf: [{ $ref: "#/components/schemas/Shared" }],
          discriminator: {
            propertyName: "kind",
            mapping: { second: "#/components/schemas/Shared" },
          },
        },
        Shared: { type: "object", additionalProperties: true },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.First.parse({ kind: "first" }), { kind: "first" });
    assert.deepEqual(generated.schemas.Second.parse({ kind: "second" }), { kind: "second" });
    assert.deepEqual(generated.schemas.Shared.parse({ kind: "first" }), { kind: "first" });
    assert.deepEqual(generated.schemas.Shared.parse({ kind: "second" }), { kind: "second" });
    assert.throws(() => generated.schemas.Shared.parse({ kind: "unknown" }));
  } finally {
    await generated.dispose();
  }
});

void test("a component reused under different discriminator properties keeps each union usable", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        ByKind: {
          oneOf: [{ $ref: "#/components/schemas/Shared" }],
          discriminator: {
            propertyName: "kind",
            mapping: { byKind: "#/components/schemas/Shared" },
          },
        },
        ByCategory: {
          oneOf: [{ $ref: "#/components/schemas/Shared" }],
          discriminator: {
            propertyName: "category",
            mapping: { byCategory: "#/components/schemas/Shared" },
          },
        },
        Shared: { type: "object", additionalProperties: true },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.ByKind.parse({ kind: "byKind" }), { kind: "byKind" });

    assert.deepEqual(generated.schemas.ByCategory.parse({ category: "byCategory" }), {
      category: "byCategory",
    });

    assert.throws(() => generated.schemas.ByKind.parse({ category: "byCategory" }));
    assert.throws(() => generated.schemas.ByCategory.parse({ kind: "byKind" }));
    assert.deepEqual(generated.schemas.Shared.parse({ kind: "byKind" }), { kind: "byKind" });

    assert.deepEqual(generated.schemas.Shared.parse({ category: "byCategory" }), {
      category: "byCategory",
    });
  } finally {
    await generated.dispose();
  }
});

void test("an explicit mapping cannot claim another branch's implicit name", () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Result: {
          oneOf: [{ $ref: "#/components/schemas/Foo" }, { $ref: "#/components/schemas/Other" }],
          discriminator: {
            propertyName: "kind",
            mapping: { Foo: "#/components/schemas/Other" },
          },
        },
        Foo: { type: "object", additionalProperties: true },
        Other: { type: "object", additionalProperties: true },
      },
    },
  };

  assert.throws(
    () => sourceFor(schema),
    /#\/components\/schemas\/Result\/oneOf\/0: Discriminator branch has no unique value/,
  );
});

void test("discriminator mapping preserves an existing property constraint", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Result: {
          oneOf: [{ $ref: "#/components/schemas/Child" }],
          discriminator: {
            propertyName: "kind",
            mapping: { bad: "#/components/schemas/Child" },
          },
        },
        Child: {
          type: "object",
          required: ["kind"],
          properties: { kind: { type: "string", pattern: "^ok$" } },
        },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.throws(() => generated.schemas.Child.parse({ kind: "bad" }));
    assert.throws(() => generated.schemas.Result.parse({ kind: "bad" }));
  } finally {
    await generated.dispose();
  }
});

void test("inline response discriminators constrain exported component validators", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {
      "/events": {
        get: {
          operationId: "getEvent",
          responses: {
            "200": {
              description: "OK",
              content: {
                "application/json": {
                  schema: {
                    oneOf: [
                      { $ref: "#/components/schemas/Good" },
                      { $ref: "#/components/schemas/Other" },
                    ],
                    discriminator: {
                      propertyName: "kind",
                      mapping: {
                        good: "#/components/schemas/Good",
                        other: "#/components/schemas/Other",
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Good: { type: "object", properties: { kind: { type: "string" } } },
        Other: { type: "object", additionalProperties: true },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.Good.parse({ kind: "good" }), { kind: "good" });
    assert.throws(() => generated.schemas.Good.parse({ kind: "other" }));
    assert.throws(() => generated.schemas.Good.parse({}));
    assert.throws(() => generated.schemas.Other.parse({ kind: "good" }));
  } finally {
    await generated.dispose();
  }
});

void test("a response that is not exported can contain inline discriminator branches", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {
      "/events": {
        get: {
          operationId: "getEvent",
          responses: {
            "400": {
              description: "Rejected",
              content: {
                "application/json": {
                  schema: {
                    oneOf: [
                      { $ref: "#/components/schemas/Good" },
                      {
                        type: "object",
                        properties: { kind: { type: "string", const: "inline" } },
                      },
                    ],
                    discriminator: {
                      propertyName: "kind",
                      mapping: { good: "#/components/schemas/Good" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Good: { type: "object", properties: { kind: { type: "string" } } },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.Good.parse({ kind: "good" }), { kind: "good" });
    assert.throws(() => generated.schemas.Good.parse({ kind: "inline" }));
  } finally {
    await generated.dispose();
  }

  // The same schema on a success response is exported, so it fails generation.
  const responses = schema.paths["/events"].get.responses;

  const exported = {
    ...schema,
    paths: {
      "/events": { get: { operationId: "getEvent", responses: { "200": responses["400"] } } },
    },
  };

  assert.throws(
    () => sourceFor(exported),
    /GET \/events\/responses\/200\/content\/application\/json\/oneOf\/1: Discriminator branch requires a component schema reference/,
  );
});

void test("parameter discriminators constrain exported component validators", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {
      "/events": {
        get: {
          operationId: "listEvents",
          parameters: [
            {
              name: "filter",
              in: "query" as const,
              schema: {
                oneOf: [
                  { $ref: "#/components/schemas/Good" },
                  { $ref: "#/components/schemas/Other" },
                ],
                discriminator: {
                  propertyName: "kind",
                  mapping: {
                    good: "#/components/schemas/Good",
                    other: "#/components/schemas/Other",
                  },
                },
              },
            },
          ],
          responses: { "200": { description: "OK" } },
        },
      },
    },
    components: {
      schemas: {
        Good: { type: "object", properties: { kind: { type: "string" } } },
        Other: { type: "object", additionalProperties: true },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.Good.parse({ kind: "good" }), { kind: "good" });
    assert.throws(() => generated.schemas.Good.parse({ kind: "other" }));
    assert.throws(() => generated.schemas.Other.parse({ kind: "good" }));
  } finally {
    await generated.dispose();
  }
});

void test("children extending a discriminator parent receive mapped or implicit values", async () => {
  const schema = {
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Event: {
          type: "object",
          required: ["kind"],
          properties: { kind: { type: "string" } },
          discriminator: {
            propertyName: "kind",
            mapping: {
              received: "#/components/schemas/Created",
              accepted: "#/components/schemas/Created",
            },
          },
        },
        Created: { allOf: [{ $ref: "#/components/schemas/Event" }] },
        Deleted: { allOf: [{ $ref: "#/components/schemas/Event" }] },
      },
    },
  };

  const generated = await loadGenerated(sourceFor(schema));

  try {
    assert.deepEqual(generated.schemas.Created.parse({ kind: "received" }), {
      kind: "received",
    });

    assert.deepEqual(generated.schemas.Created.parse({ kind: "accepted" }), {
      kind: "accepted",
    });

    assert.throws(() => generated.schemas.Created.parse({ kind: "Deleted" }));

    assert.deepEqual(generated.schemas.Deleted.parse({ kind: "Deleted" }), {
      kind: "Deleted",
    });

    assert.throws(() => generated.schemas.Deleted.parse({ kind: "other" }));
  } finally {
    await generated.dispose();
  }
});

void test("external schema refs are bundled before conversion", async () => {
  const directory = await mkdtemp(resolve(import.meta.dirname, ".generation-"));

  const schema = {
    openapi: "3.1.0",
    info: { title: "External", version: "1" },
    paths: {},
    components: { schemas: { Item: { $ref: "./item.json" } } },
  };

  await writeFile(resolve(directory, "schema.json"), JSON.stringify(schema));

  await writeFile(
    resolve(directory, "item.json"),
    JSON.stringify({
      type: "object",
      required: ["name"],
      properties: { name: { type: "string" } },
    }),
  );

  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    const file = req.url?.endsWith("/item.json") ? "item.json" : "schema.json";
    res.end(readFileSync(resolve(directory, file)));
  });

  await new Promise<void>((listen) => server.listen(0, "127.0.0.1", listen));

  try {
    const local = await generateZodSources(pathToFileURL(resolve(directory, "schema.json")));

    const address = server.address();
    assert.ok(address && typeof address !== "string");

    const remote = await generateZodSources(
      new URL(`http://127.0.0.1:${address.port}/schema.json`),
    );

    const generated = await loadGenerated(local);

    try {
      assert.deepEqual(generated.schemas.Item.parse({ name: "Hotel" }), { name: "Hotel" });
      assert.match(remote, /export const Item/);
    } finally {
      await generated.dispose();
    }
  } finally {
    await new Promise<void>((close, reject) =>
      server.close((error) => (error ? reject(error) : close())),
    );

    await rm(directory, { recursive: true, force: true });
  }
});

void test("unsupported documents and schemas fail before files are written", () => {
  const base = structuredClone(document);

  assert.throws(
    () => sourceFor({ ...base, jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema" }),
    /custom dialects or top-level \$defs/,
  );

  assert.throws(() => sourceFor({ ...base, $defs: { Extra: { type: "string" } } }), /\$defs/);

  const keyword = structuredClone(document) as any;
  keyword.components.schemas.Item.if = { type: "object" };
  assert.throws(() => sourceFor(keyword), /Unsupported keyword if/);

  const sibling = structuredClone(document) as any;
  sibling.components.schemas.Wrapper = { $ref: "#/components/schemas/Item", type: "object" };
  assert.throws(() => sourceFor(sibling), /alongside \$ref/);

  const externalRef = structuredClone(document) as any;

  externalRef.components.parameters = {
    Id: { name: "id", in: "path", required: true, schema: { type: "string" } },
  };

  externalRef.components.schemas.Item = { $ref: "#/components/parameters/Id" };
  assert.throws(() => sourceFor(externalRef), /Unsupported schema reference/);

  const media = structuredClone(document) as any;
  media.paths["/items"].post.requestBody.content["text/plain"] = { schema: { type: "string" } };
  assert.throws(() => sourceFor(media), /single application\/json media type/);

  const missingSchema = structuredClone(document) as any;
  delete missingSchema.paths["/items"].post.requestBody.content["application/json"].schema;
  assert.throws(() => sourceFor(missingSchema), /Request body has no schema/);

  const missingId = structuredClone(document) as any;
  delete missingId.paths["/items"].post.operationId;
  assert.throws(() => sourceFor(missingId), /POST \/items: Missing operationId/);

  const duplicate = structuredClone(document) as any;
  duplicate.paths["/items"].post.operationId = "updateItem";
  assert.throws(() => sourceFor(duplicate), /Duplicate operationId: updateItem/);

  const badName = structuredClone(document) as any;
  badName.components.schemas["not-a-name"] = { type: "string" };
  assert.throws(() => sourceFor(badName), /Cannot emit this name as a schema export/);

  const collision = structuredClone(document) as any;
  collision.components.schemas.createItemRequestBody = { type: "string" };
  assert.throws(() => sourceFor(collision), /createItemRequestBody: Duplicate schema export/);

  const untyped = structuredClone(document) as any;
  untyped.components.schemas.Item = { minLength: 1 };
  assert.throws(() => sourceFor(untyped), /Constraints without a type/);

  const tuple = structuredClone(document) as any;
  tuple.components.schemas.Item = { type: "array", items: [{ type: "string" }] };
  assert.throws(() => sourceFor(tuple), /Tuple items require prefixItems/);
});

void test("nested validation failures are recoverable and stop at the first schema", () => {
  const model = Effect.runSync(
    decode({
      openapi: "3.1.0",
      info: document.info,
      paths: {},
      components: {
        schemas: {
          First: { type: "object", properties: { value: { type: "string", if: {} } } },
          Second: { discriminator: { propertyName: "kind" } },
        },
      },
    }),
  );

  const message = Effect.runSync(
    zodSources(model, {}).pipe(
      Effect.catchTag("ZodGenerationError", (error) => Effect.succeed(error.message)),
    ),
  );

  assert.equal(message, "#/components/schemas/First/properties/value: Unsupported keyword if");
});

void test("reference and keyword decoding failures stay in the typed error channel", () => {
  const failureFor = (schema: Parameters<typeof decode>[0]) => {
    const model = Effect.runSync(decode(schema));
    return Effect.runSync(Effect.flip(zodSources(model, {})));
  };

  const unresolved = failureFor({
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: { schemas: { Missing: { $ref: "#/components/schemas/Absent" } } },
  });

  assert.ok(unresolved instanceof ZodGenerationError);
  assert.equal(unresolved.message, "#/components/schemas/Absent: Unresolved reference");

  const malformed = failureFor({
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: { schemas: { Bad: { type: "object", properties: { field: 1 } } } },
  });

  assert.ok(malformed instanceof ZodGenerationError);

  assert.equal(
    malformed.message,
    "#/components/schemas/Bad/properties/field: Expected a JSON schema",
  );
});

void test("Zod conversion failures preserve the export name and original cause", () => {
  const model = Effect.runSync(
    decode({
      openapi: "3.1.0",
      info: document.info,
      paths: {},
      components: { schemas: { Broken: { type: "string", pattern: "[" } } },
    }),
  );

  const failure = Effect.runSync(Effect.flip(zodSources(model, {})));
  assert.ok(failure instanceof ZodGenerationError);
  assert.match(failure.message, /^Broken: /);
  assert.ok(failure.cause instanceof SyntaxError);
});

void test("generation and route effects can be rerun without retaining traversal state", async () => {
  const model = Effect.runSync(
    decode({
      ...document,
      components: {
        schemas: {
          Anything: true,
          Nothing: false,
          Node: {
            type: "object",
            properties: {
              next: { $ref: "#/components/schemas/Node" },
              value: { $ref: "#/components/schemas/Anything" },
              forbidden: { $ref: "#/components/schemas/Nothing" },
            },
          },
          Item: document.components.schemas.Item,
        },
      },
    }),
  );

  const original = structuredClone(model);
  const routeEffect = operationRoutes(model);
  const firstRoutes = Effect.runSync(routeEffect);
  const secondRoutes = Effect.runSync(routeEffect);
  assert.notEqual(firstRoutes, secondRoutes);
  assert.deepEqual(firstRoutes, secondRoutes);
  assert.equal(Object.getPrototypeOf(secondRoutes), null);

  const generation = zodSources(model, firstRoutes);
  const firstSource = Effect.runSync(generation);
  assert.equal(Effect.runSync(generation), firstSource);
  assert.deepEqual(model, original);
  const generated = await loadGenerated(firstSource);

  try {
    assert.deepEqual(generated.schemas.Node.parse({ next: { value: 42 } }), {
      next: { value: 42 },
    });

    assert.throws(() => generated.schemas.Node.parse({ forbidden: 42 }));
    assert.equal(generated.schemas.Anything.parse(42), 42);
    assert.throws(() => generated.schemas.Nothing.parse(42));
  } finally {
    await generated.dispose();
  }
});

const snakeCaseDocument = {
  openapi: "3.1.0",
  info: { title: "Reservations", version: "1" },
  paths: {
    "/reservations": {
      post: {
        operationId: "createReservation",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["guest_name", "check_in"],
                properties: {
                  guest_name: { type: "string" },
                  check_in: { type: "string", format: "date" },
                  room: { $ref: "#/components/schemas/Room" },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Created",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Reservation" } },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Address: {
        type: "object",
        required: ["street_line"],
        properties: { street_line: { type: "string" }, postal_code: { type: "string" } },
      },
      Guest: {
        type: "object",
        required: ["first_name", "home_address"],
        properties: {
          first_name: { type: "string" },
          home_address: { $ref: "#/components/schemas/Address" },
          past_stays: {
            type: "array",
            items: {
              type: "object",
              required: ["hotel_id"],
              properties: { hotel_id: { type: "string" } },
            },
          },
        },
      },
      Room: {
        type: "object",
        required: ["room_number"],
        properties: {
          room_number: { type: "integer" },
          status: { type: "string", enum: ["in_progress", "checked_out"] },
          kind_code: { const: "suite_room" },
          amenities: {
            type: "object",
            patternProperties: { "^extra_[a-z]+$": { type: "string" } },
          },
        },
      },
      Reservation: {
        allOf: [
          { $ref: "#/components/schemas/Guest" },
          {
            type: "object",
            required: ["reservation_id"],
            properties: { reservation_id: { type: "string" } },
          },
        ],
      },
      Payment: {
        oneOf: [
          { $ref: "#/components/schemas/Card" },
          { $ref: "#/components/schemas/BankTransfer" },
        ],
        discriminator: {
          propertyName: "payment_method",
          mapping: {
            credit_card: "#/components/schemas/Card",
            bank_transfer: "#/components/schemas/BankTransfer",
          },
        },
      },
      Card: {
        type: "object",
        required: ["payment_method", "card_last4"],
        properties: { payment_method: { type: "string" }, card_last4: { type: "string" } },
      },
      BankTransfer: {
        type: "object",
        required: ["payment_method", "iban_number"],
        properties: { payment_method: { type: "string" }, iban_number: { type: "string" } },
      },
    },
  },
};

function generateZod(
  model: Parameters<typeof zod.generate>[0],
  options: Parameters<typeof zod.generate>[1],
) {
  const generated = zod.generate(model, options);
  return Effect.isEffect(generated) ? generated : Effect.succeed(generated);
}

function camelCaseSourceFor(schema: Parameters<typeof decode>[0]) {
  return Effect.runSync(generateZod(Effect.runSync(decode(schema)), { camelCase: true }));
}

function camelCaseFailureFor(schema: Parameters<typeof decode>[0]) {
  return Effect.runSync(
    Effect.flip(generateZod(Effect.runSync(decode(schema)), { camelCase: true })),
  );
}

void test("camelCase renames snake_case fields in component and request body validators", async () => {
  const model = Effect.runSync(decode(snakeCaseDocument));
  const original = structuredClone(model);
  const source = Effect.runSync(generateZod(model, { camelCase: true }));
  assert.deepEqual(model, original);

  for (const name of [
    "firstName",
    "homeAddress",
    "pastStays",
    "hotelId",
    "streetLine",
    "postalCode",
    "roomNumber",
    "kindCode",
    "reservationId",
    "paymentMethod",
    "cardLast4",
    "ibanNumber",
    "guestName",
    "checkIn",
  ]) {
    assert.match(source, new RegExp(`"${name}"`), name);
  }

  for (const name of [
    "first_name",
    "home_address",
    "past_stays",
    "hotel_id",
    "street_line",
    "postal_code",
    "room_number",
    "kind_code",
    "reservation_id",
    "payment_method",
    "card_last4",
    "iban_number",
    "guest_name",
    "check_in",
  ]) {
    assert.doesNotMatch(source, new RegExp(`"${name}"`), name);
  }

  assert.match(source, /\)\), "paymentMethod", 2, new Map<string, number>/);
  assert.match(source, /import type \{ components, operations \} from "\.\/types";/);
  assert.match(source, /as z\.ZodType<components\["schemas"\]\["Guest"\]>;/);

  const generated = await loadGenerated(source);

  try {
    const guest = {
      firstName: "Ada",
      homeAddress: { streetLine: "1 Main St", postalCode: "12345" },
      pastStays: [{ hotelId: "h1" }],
    };

    assert.deepEqual(generated.schemas.Guest.parse(guest), guest);

    assert.throws(() =>
      generated.schemas.Guest.parse({
        first_name: "Ada",
        homeAddress: { streetLine: "1 Main St" },
      }),
    );

    assert.throws(() =>
      generated.schemas.Guest.parse({ firstName: "Ada", homeAddress: { street_line: "x" } }),
    );

    assert.throws(() =>
      generated.schemas.Guest.parse({ ...guest, pastStays: [{ hotel_id: "h1" }] }),
    );

    assert.deepEqual(generated.schemas.Reservation.parse({ ...guest, reservationId: "r1" }), {
      ...guest,
      reservationId: "r1",
    });

    assert.throws(() => generated.schemas.Reservation.parse({ ...guest, reservation_id: "r1" }));

    const card = { paymentMethod: "credit_card", cardLast4: "4242" };
    assert.deepEqual(generated.schemas.Payment.parse(card), card);
    assert.deepEqual(generated.schemas.Card.parse(card), card);

    assert.deepEqual(
      generated.schemas.Payment.parse({ paymentMethod: "bank_transfer", ibanNumber: "DE00" }),
      { paymentMethod: "bank_transfer", ibanNumber: "DE00" },
    );

    assert.throws(() =>
      generated.schemas.Payment.parse({ payment_method: "credit_card", cardLast4: "4242" }),
    );

    assert.throws(() =>
      generated.schemas.Payment.parse({ paymentMethod: "bank_transfer", cardLast4: "4242" }),
    );

    const missingIban = generated.schemas.Payment.safeParse({ paymentMethod: "bank_transfer" });
    assert.equal(missingIban.success, false);

    if (!missingIban.success)
      assert.deepEqual(
        missingIban.error.issues.map((issue: ZodIssue) => issue.path),
        [["ibanNumber"]],
      );

    const body = { guestName: "Ada", checkIn: "2026-01-01", room: { roomNumber: 101 } };
    assert.deepEqual(generated.schemas.createReservationRequestBody.parse(body), body);

    assert.throws(() =>
      generated.schemas.createReservationRequestBody.parse({
        guest_name: "Ada",
        checkIn: "2026-01-01",
      }),
    );
  } finally {
    await generated.dispose();
  }
});

void test("camelCase keeps enum and const values and patternProperties keys", async () => {
  const source = camelCaseSourceFor(snakeCaseDocument);
  assert.match(source, /"in_progress"/);
  assert.match(source, /"checked_out"/);
  assert.match(source, /"suite_room"/);
  assert.match(source, /"\^extra_\[a-z\]\+\$"/);
  assert.match(source, /"credit_card"/);

  const generated = await loadGenerated(source);

  try {
    const room = {
      roomNumber: 101,
      status: "in_progress",
      kindCode: "suite_room",
      amenities: { extra_wifi: "yes" },
    };

    assert.deepEqual(generated.schemas.Room.parse(room), room);
    assert.throws(() => generated.schemas.Room.parse({ roomNumber: 101, status: "inProgress" }));
    assert.throws(() => generated.schemas.Room.parse({ roomNumber: 101, kindCode: "suiteRoom" }));

    // The pattern still matches the API spelling, so only the snake_case key is checked.
    assert.throws(() =>
      generated.schemas.Room.parse({ roomNumber: 101, amenities: { extra_wifi: 1 } }),
    );

    assert.deepEqual(
      generated.schemas.Room.parse({ roomNumber: 101, amenities: { extraWifi: 1 } }),
      { roomNumber: 101, amenities: { extraWifi: 1 } },
    );
  } finally {
    await generated.dispose();
  }
});

void test("camelCase rejects two fields that become the same name", () => {
  const direct = camelCaseFailureFor({
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        User: {
          type: "object",
          properties: { user_id: { type: "string" }, userId: { type: "string" } },
        },
      },
    },
  });

  assert.ok(direct instanceof ZodGenerationError);

  assert.match(
    direct.message,
    /^#\/components\/schemas\/User: user_id and userId both become userId$/,
  );

  const inherited = camelCaseFailureFor({
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        Base: { type: "object", properties: { user_id: { type: "string" } } },
        Child: {
          allOf: [
            { $ref: "#/components/schemas/Base" },
            { type: "object", properties: { userId: { type: "string" } } },
          ],
        },
      },
    },
  });

  assert.ok(inherited instanceof ZodGenerationError);

  assert.match(
    inherited.message,
    /^#\/components\/schemas\/Child: user_id and userId both become userId$/,
  );

  const body = camelCaseFailureFor({
    openapi: "3.1.0",
    info: document.info,
    paths: {
      "/users": {
        post: {
          operationId: "createUser",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  allOf: [
                    { $ref: "#/components/schemas/Base" },
                    { type: "object", properties: { userId: { type: "string" } } },
                  ],
                },
              },
            },
          },
          responses: { "204": { description: "Created" } },
        },
      },
    },
    components: {
      schemas: { Base: { type: "object", properties: { user_id: { type: "string" } } } },
    },
  });

  assert.ok(body instanceof ZodGenerationError);
  assert.match(body.message, /^POST \/users: user_id and userId both become userId$/);

  const snakeOnly = sourceFor({
    openapi: "3.1.0",
    info: document.info,
    paths: {},
    components: {
      schemas: {
        User: {
          type: "object",
          properties: { user_id: { type: "string" }, userId: { type: "string" } },
        },
      },
    },
  });

  assert.match(snakeOnly, /"user_id"/);
});

void test("camelCase false or omitted leaves generation unchanged", () => {
  const model = Effect.runSync(decode(snakeCaseDocument));
  const routes = Effect.runSync(operationRoutes(model));
  const omitted = Effect.runSync(generateZod(model, {}));

  assert.equal(Effect.runSync(generateZod(model, { camelCase: false })), omitted);
  assert.equal(Effect.runSync(zodSources(model, routes)), omitted);
  assert.equal(Effect.runSync(zodSources(model, routes, { camelCase: false })), omitted);
  assert.match(omitted, /"first_name"/);
  assert.match(omitted, /"payment_method"/);
  assert.doesNotMatch(omitted, /"firstName"/);
  assert.notEqual(Effect.runSync(generateZod(model, { camelCase: true })), omitted);
});

void test("invalid generator options fail in the typed error channel", () => {
  const model = Effect.runSync(decode(document));

  for (const options of [{ camelCase: "yes" }, { outputPath: 1 }]) {
    const failure = Effect.runSync(Effect.flip(generateZod(model, options)));
    assert.ok(failure instanceof ZodGenerationError);
    assert.equal(failure.message, "#: Invalid generator options");
  }

  assert.equal(
    Effect.runSync(generateZod(model, { unknown: 1 })),
    Effect.runSync(generateZod(model, {})),
  );
});

void test("camelCase validators type-check against camelCase types", async () => {
  const {
    Payment: _payment,
    Card: _card,
    BankTransfer: _bank,
    ...schemas
  } = snakeCaseDocument.components.schemas;

  const model = Effect.runSync(decode({ ...snakeCaseDocument, components: { schemas } }));
  const typed = typescript.generate(model, { camelCase: true, silent: true });
  const nodes = Effect.isEffect(typed) ? Effect.runSync(typed) : typed;
  const directory = await mkdtemp(resolve(import.meta.dirname, ".generation-"));

  try {
    const outputPath = resolve(directory, "zod-schema.ts");

    await writeFile(
      resolve(directory, "types.ts"),
      nodes.map((node) => astToString([node])).join("\n"),
    );

    await writeFile(
      outputPath,
      await Effect.runPromise(generateZod(model, { camelCase: true, outputPath })),
    );

    await writeFile(
      resolve(directory, "consumer.ts"),
      `
      import { Guest, Reservation, Room, createReservationRequestBody } from "./zod-schema";
      import type { components, operations } from "./types";
      type Body = operations["createReservation"]["requestBody"]["content"]["application/json"];
      const guestInput: components["schemas"]["Guest"] = {
        firstName: "Ada",
        homeAddress: { streetLine: "1 Main St", postalCode: "12345" },
        pastStays: [{ hotelId: "h1" }],
      };
      const guest: components["schemas"]["Guest"] = Guest.parse(guestInput);
      const reservation: components["schemas"]["Reservation"] = Reservation.parse({
        ...guestInput,
        reservationId: "r1",
      });
      const room: components["schemas"]["Room"] = Room.parse({ roomNumber: 1, status: "in_progress" });
      const bodyInput: Body = { guestName: "Ada", checkIn: "2026-01-01", room: { roomNumber: 1 } };
      const body: Body = createReservationRequestBody.parse(bodyInput);
      const names: string[] = [guest.homeAddress.streetLine, reservation.reservationId, body.guestName];
      void room;
      void names;
    `,
    );

    const compiler = [
      resolve(import.meta.dirname, "../node_modules/typescript/bin/tsc"),
      resolve(import.meta.dirname, "../../../node_modules/typescript/bin/tsc"),
    ].find((path) => existsSync(path));

    assert.ok(compiler);

    execFileSync(process.execPath, [
      compiler,
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--target",
      "ES2022",
      "--module",
      "ESNext",
      "--moduleResolution",
      "bundler",
      resolve(directory, "consumer.ts"),
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const operationDocument = {
  openapi: "3.1.0",
  info: document.info,
  paths: {
    "/hotels/{hotel_id}/rooms": {
      get: {
        operationId: "listRooms",
        parameters: [
          {
            name: "hotel_id",
            in: "path" as const,
            required: true,
            schema: { type: "string", minLength: 1 },
          },
          { name: "guest_count", in: "query" as const, schema: { type: "integer", minimum: 1 } },
          {
            name: "tags",
            in: "query" as const,
            required: true,
            schema: { type: "array", items: { type: "string" } },
          },
          { name: "X-Trace", in: "header" as const, schema: { type: "string", minLength: 4 } },
        ],
        responses: {
          "200": {
            description: "Rooms",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["data"],
                  properties: {
                    data: { type: "array", items: { $ref: "#/components/schemas/Room" } },
                    next_cursor: { type: ["string", "null"] },
                  },
                },
              },
            },
          },
          "404": {
            description: "Missing",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["missing_detail"],
                  properties: { missing_detail: { type: "string" } },
                },
              },
            },
          },
        },
      },
      post: {
        operationId: "createRoom",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/Room" } } },
        },
        responses: {
          "200": {
            description: "Existing",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Room" } } },
          },
          "201": {
            description: "Created",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["room_id"],
                  properties: { room_id: { type: "string" } },
                },
              },
            },
          },
        },
      },
    },
    "/rooms/{room_id}": {
      delete: {
        operationId: "rooms.delete",
        parameters: [
          { name: "room_id", in: "path" as const, required: true, schema: { type: "string" } },
        ],
        responses: { "204": { description: "Deleted" } },
      },
    },
  },
  components: {
    schemas: {
      Room: {
        type: "object",
        required: ["room_number"],
        properties: { room_number: { type: "integer" } },
      },
    },
  },
};

void test("operations export validators for their parameters and JSON success response", async () => {
  const source = sourceFor(operationDocument);

  for (const [name, type] of [
    ["ListRoomsRequestPathSchema", 'NonNullable<operations["listRooms"]["parameters"]["path"]>'],
    ["ListRoomsRequestQuerySchema", 'NonNullable<operations["listRooms"]["parameters"]["query"]>'],
    [
      "ListRoomsRequestHeaderSchema",
      'NonNullable<operations["listRooms"]["parameters"]["header"]>',
    ],
    [
      "ListRoomsResponseSchema",
      'operations["listRooms"]["responses"]["200"]["content"]["application/json"]',
    ],
    [
      "CreateRoomResponseSchema",
      'operations["createRoom"]["responses"]["200"]["content"]["application/json"] | operations["createRoom"]["responses"]["201"]["content"]["application/json"]',
    ],
    // An operationId that is not an identifier is spelled as its `types.ts` root type is.
    [
      "Rooms_deleteRequestPathSchema",
      'NonNullable<operations["rooms.delete"]["parameters"]["path"]>',
    ],
  ] as const) {
    assert.ok(
      source.includes(`export const ${name} = `) && source.includes(` as z.ZodType<${type}>;`),
      name,
    );
  }

  // Locations without parameters, error responses, and empty responses get no export.
  assert.doesNotMatch(source, /RequestCookieSchema|Rooms_deleteResponseSchema|missing_detail/);

  assert.match(
    source,
    /\/\*\* @deprecated Use `CreateRoomRequestBodySchema`\. \*\/\nexport const createRoomRequestBody = CreateRoomRequestBodySchema;/,
  );

  const generated = await loadGenerated(source);

  try {
    const schemas = generated.schemas;
    assert.equal(schemas.createRoomRequestBody, schemas.CreateRoomRequestBodySchema);

    const query = { tags: ["sea"], guest_count: 2, extra: true };
    assert.deepEqual(schemas.ListRoomsRequestQuerySchema.parse(query), query);
    assert.deepEqual(schemas.ListRoomsRequestQuerySchema.parse({ tags: [] }), { tags: [] });
    assert.throws(() => schemas.ListRoomsRequestQuerySchema.parse({ guest_count: 2 }));
    assert.throws(() => schemas.ListRoomsRequestQuerySchema.parse({ tags: [], guest_count: 0 }));

    assert.deepEqual(schemas.ListRoomsRequestPathSchema.parse({ hotel_id: "h1" }), {
      hotel_id: "h1",
    });

    assert.throws(() => schemas.ListRoomsRequestPathSchema.parse({}));
    assert.deepEqual(schemas.ListRoomsRequestHeaderSchema.parse({}), {});
    assert.throws(() => schemas.ListRoomsRequestHeaderSchema.parse({ "X-Trace": "abc" }));
    assert.throws(() => schemas.Rooms_deleteRequestPathSchema.parse({}));

    const page = { data: [{ room_number: 1 }], next_cursor: null };
    assert.deepEqual(schemas.ListRoomsResponseSchema.parse(page), page);
    assert.throws(() => schemas.ListRoomsResponseSchema.parse({ data: [{}] }));
    assert.throws(() => schemas.ListRoomsResponseSchema.parse({ next_cursor: null }));

    // Several success responses validate as any one of them.
    assert.deepEqual(schemas.CreateRoomResponseSchema.parse({ room_number: 1 }), {
      room_number: 1,
    });

    assert.deepEqual(schemas.CreateRoomResponseSchema.parse({ room_id: "r1" }), { room_id: "r1" });
    assert.throws(() => schemas.CreateRoomResponseSchema.parse({}));
  } finally {
    await generated.dispose();
  }
});

void test("camelCase operation validators type-check against camelCase types", async () => {
  const model = Effect.runSync(decode(operationDocument));
  const typed = typescript.generate(model, { camelCase: true, silent: true });
  const nodes = Effect.isEffect(typed) ? Effect.runSync(typed) : typed;
  const directory = await mkdtemp(resolve(import.meta.dirname, ".generation-"));

  try {
    const outputPath = resolve(directory, "zod-schema.ts");

    await writeFile(
      resolve(directory, "types.ts"),
      nodes.map((node) => astToString([node])).join("\n"),
    );

    await writeFile(
      outputPath,
      await Effect.runPromise(generateZod(model, { camelCase: true, outputPath })),
    );

    await writeFile(
      resolve(directory, "consumer.ts"),
      `
      import {
        CreateRoomRequestBodySchema,
        CreateRoomResponseSchema,
        ListRoomsRequestHeaderSchema,
        ListRoomsRequestPathSchema,
        ListRoomsRequestQuerySchema,
        ListRoomsResponseSchema,
        Rooms_deleteRequestPathSchema,
        createRoomRequestBody,
      } from "./zod-schema";
      import type { components } from "./types";
      type Room = components["schemas"]["Room"];
      const query: { tags: string[]; guestCount?: number } = ListRoomsRequestQuerySchema.parse({ tags: [] });
      const path: { hotelId: string } = ListRoomsRequestPathSchema.parse({ hotelId: "h1" });
      const header: { "X-Trace"?: string } = ListRoomsRequestHeaderSchema.parse({});
      const removed: { roomId: string } = Rooms_deleteRequestPathSchema.parse({ roomId: "r1" });
      const page: { data: Room[]; nextCursor?: string | null } = ListRoomsResponseSchema.parse({ data: [] });
      const created: Room | { roomId: string } = CreateRoomResponseSchema.parse({ roomId: "r1" });
      const body: Room = CreateRoomRequestBodySchema.parse({ roomNumber: 1 });
      const alias: Room = createRoomRequestBody.parse({ roomNumber: 1 });
      void [query, path, header, removed, page, created, body, alias];
    `,
    );

    const compiler = [
      resolve(import.meta.dirname, "../node_modules/typescript/bin/tsc"),
      resolve(import.meta.dirname, "../../../node_modules/typescript/bin/tsc"),
    ].find((path) => existsSync(path));

    assert.ok(compiler);

    execFileSync(process.execPath, [
      compiler,
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--target",
      "ES2022",
      "--module",
      "ESNext",
      "--moduleResolution",
      "bundler",
      resolve(directory, "consumer.ts"),
    ]);

    const schemas = await import(pathToFileURL(outputPath).href);

    assert.deepEqual(schemas.ListRoomsRequestQuerySchema.parse({ tags: [], guestCount: 2 }), {
      tags: [],
      guestCount: 2,
    });

    assert.throws(() => schemas.ListRoomsRequestQuerySchema.parse({ tags: [], guestCount: 0 }));
    assert.throws(() => schemas.ListRoomsRequestPathSchema.parse({ hotel_id: "h1" }));
    assert.throws(() => schemas.ListRoomsResponseSchema.parse({ data: [{ room_number: 1 }] }));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("camelCase rejects two parameters that become the same name", () => {
  const failure = camelCaseFailureFor({
    openapi: "3.1.0",
    info: document.info,
    paths: {
      "/users": {
        get: {
          operationId: "listUsers",
          parameters: [
            { name: "user_id", in: "query", schema: { type: "string" } },
            { name: "userId", in: "query", schema: { type: "string" } },
          ],
          responses: { "204": { description: "None" } },
        },
      },
    },
    components: { schemas: {} },
  });

  assert.equal(
    failure.message,
    "GET /users: user_id and userId both become userId in query parameters",
  );
});

const middlewareDocument = {
  openapi: "3.1.0",
  info: { title: "Items", version: "1" },
  paths: {
    "/items": {
      post: {
        operationId: "createItem",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["item_name"],
                properties: { item_name: { type: "string" } },
              },
            },
          },
        },
        responses: { "201": { description: "Created" } },
      },
    },
    "/items/{id}": {
      put: {
        operationId: "updateItem",
        parameters: [
          { name: "id", in: "path" as const, required: true, schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/Item" } } },
        },
        responses: {
          "200": {
            description: "Updated",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Item" } } },
          },
          "204": { description: "Unchanged" },
          "4XX": {
            description: "Rejected",
            content: {
              "application/problem+json": {
                schema: {
                  type: "object",
                  required: ["title"],
                  properties: { title: { type: "string" } },
                },
              },
            },
          },
          default: {
            description: "Failed",
            content: {
              "text/plain": { schema: { type: "string" } },
              "*/*": {
                schema: {
                  type: "object",
                  required: ["error_code"],
                  properties: { error_code: { type: "integer" } },
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Item: {
        type: "object",
        required: ["item_name"],
        properties: { item_name: { type: "string", minLength: 1 } },
      },
    },
  },
};

function middlewareSourceFor(options: { readonly camelCase?: boolean } = {}) {
  return Effect.runSync(
    generateZod(Effect.runSync(decode(middlewareDocument)), {
      ...options,
      validationMiddleware: true,
    }),
  );
}

/** A client whose fetch answers with `respond` and records the requests that reached it. */
function middlewareClient(
  schemas: Record<string, unknown>,
  respond: () => Response,
): { client: ReturnType<typeof createClient>; sent: Request[] } {
  const sent: Request[] = [];

  const client = createClient({
    baseUrl: "https://api.test",
    fetch: async (request: Request) => {
      sent.push(request);
      return respond();
    },
  });

  client.use({
    onRequest: schemas.onRequestValidation as never,
    onResponse: schemas.onResponseValidation as never,
  });

  return { client, sent };
}

/** The generated `OpenApiValidationError`, as the tests read it. */
interface ValidationError extends Error {
  readonly direction: "request" | "response";
  readonly method: string;
  readonly schemaPath: string;
  readonly status: number | undefined;
  readonly issues: readonly { readonly path: readonly PropertyKey[] }[];
}

function validationErrorClass(schemas: Record<string, unknown>) {
  return schemas.OpenApiValidationError as abstract new (...args: never[]) => ValidationError;
}

function json(status: number, body: unknown, contentType = "application/json") {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": contentType } });
}

void test("validation middleware is generated only when requested", () => {
  const source = sourceFor(middlewareDocument);
  assert.doesNotMatch(source, /onRequestValidation|onResponseValidation|OpenApiValidationError/);

  const middleware = middlewareSourceFor();
  assert.match(middleware, /export async function onRequestValidation\(/);
  assert.match(middleware, /export async function onResponseValidation\(/);
  assert.match(middleware, /export class OpenApiValidationError extends Error/);
  assert.match(middleware, /"PUT \/items\/\{id\}": \{/);
  assert.match(middleware, /"4XX": \{/);
  assert.doesNotMatch(middleware, /"text\/plain"/);
  assert.doesNotMatch(middleware, /wireDefinitions|__openapiWireComponents/);
  const table = middleware.slice(middleware.indexOf("const __openapiValidation"));
  // A body that only references a component reuses the component's export.
  assert.equal(table.match(/"request": \(\) => Item,/g)?.length, 1);
  assert.equal(table.match(/"application\/json": \(\) => Item,/g)?.length, 1);
  // Other request bodies reuse their `<OperationId>RequestBodySchema` export.
  assert.match(table, /"request": \(\) => CreateItemRequestBodySchema,/);
  // Only the inline 4XX and default response schemas are compiled for the middleware.
  assert.equal(table.match(/z\.compile/g)?.length, 2);
});

void test("validation middleware validates JSON bodies through openapi-fetch", async () => {
  const generated = await loadGenerated(middlewareSourceFor());
  const OpenApiValidationError = validationErrorClass(generated.schemas);

  const put = (client: ReturnType<typeof createClient>, body: unknown) =>
    client.PUT("/items/{id}" as never, { params: { path: { id: "1" } }, body } as never);

  try {
    const valid = middlewareClient(generated.schemas, () => json(200, { item_name: "Lamp" }));
    const ok = await put(valid.client, { item_name: "Lamp" });
    assert.deepEqual(ok.data, { item_name: "Lamp" });
    assert.equal(valid.sent.length, 1);
    // The middleware reads a clone, so the request body still reaches fetch.
    assert.deepEqual(await valid.sent[0]?.json(), { item_name: "Lamp" });

    await assert.rejects(put(valid.client, { item_name: "" }), (error: unknown) => {
      assert.ok(error instanceof OpenApiValidationError);
      assert.equal(error.direction, "request");
      assert.equal(error.method, "PUT");
      assert.equal(error.schemaPath, "/items/{id}");
      assert.equal(error.status, undefined);
      assert.deepEqual(error.issues[0]?.path, ["item_name"]);
      assert.match(error.message, /^Invalid request body for PUT \/items\/\{id\}\n/);
      return true;
    });

    assert.equal(valid.sent.length, 1, "an invalid request is not sent");

    const wrong = middlewareClient(generated.schemas, () => json(200, { name: "Lamp" }));

    await assert.rejects(put(wrong.client, { item_name: "Lamp" }), (error: unknown) => {
      assert.ok(error instanceof OpenApiValidationError);
      assert.equal(error.direction, "response");
      assert.equal(error.status, 200);
      assert.match(error.message, /^Invalid response body for PUT \/items\/\{id\} 200\n/);
      return true;
    });

    const ranged = (body: unknown) =>
      middlewareClient(generated.schemas, () => json(404, body, "application/problem+json"));

    assert.deepEqual(
      (await put(ranged({ title: "Missing" }).client, { item_name: "Lamp" })).error,
      {
        title: "Missing",
      },
    );

    await assert.rejects(
      put(ranged({ detail: "Missing" }).client, { item_name: "Lamp" }),
      (error: unknown) => error instanceof OpenApiValidationError && error.status === 404,
    );

    // `default` documents `*/*`, which matches any JSON response.
    await assert.rejects(
      put(middlewareClient(generated.schemas, () => json(500, { error_code: "E1" })).client, {
        item_name: "Lamp",
      }),
      (error: unknown) => error instanceof OpenApiValidationError && error.status === 500,
    );

    const skipped = [
      () => new Response(null, { status: 204 }),
      () => new Response("oops", { status: 500, headers: { "content-type": "text/plain" } }),
    ];

    await Effect.runPromise(
      Effect.forEach(
        skipped,
        (respond) =>
          Effect.promise(() =>
            put(middlewareClient(generated.schemas, respond).client, {
              item_name: "Lamp",
            }),
          ),
        { discard: true },
      ),
    );
  } finally {
    await generated.dispose();
  }
});

void test("camelCase validation middleware validates the wire field names", async () => {
  const source = middlewareSourceFor({ camelCase: true });
  assert.match(source, /const wireDefinitions: Record<"Item", z\.core\.JSONSchema\.JSONSchema>/);
  // The wire Item validator is compiled once and shared by the request and the 200 response.
  assert.match(source, /const __openapiWireComponents = \{\n {2}"Item": __openapiLazy\(/);
  assert.equal(source.match(/__openapiWireComponents\.Item/g)?.length, 2);
  const generated = await loadGenerated(source);
  const { onRequestValidation, onResponseValidation, Item } = generated.schemas;

  const request = (body: unknown) =>
    new Request("https://api.test/items/1", {
      method: "PUT",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });

  try {
    assert.deepEqual(Item.parse({ itemName: "Lamp" }), { itemName: "Lamp" });
    const schemaPath = "/items/{id}";

    assert.equal(
      await onRequestValidation({ request: request({ item_name: "Lamp" }), schemaPath }),
      undefined,
    );

    await assert.rejects(
      onRequestValidation({ request: request({ itemName: "Lamp" }), schemaPath }),
    );

    assert.equal(
      await onResponseValidation({
        request: request({}),
        response: json(200, { item_name: "Lamp" }),
        schemaPath,
      }),
      undefined,
    );

    await assert.rejects(
      onResponseValidation({
        request: request({}),
        response: json(200, { itemName: "Lamp" }),
        schemaPath,
      }),
    );
  } finally {
    await generated.dispose();
  }
});

void test("validation middleware names cannot be reused by component exports", () => {
  const failure = Effect.runSync(
    Effect.flip(
      generateZod(
        Effect.runSync(
          decode({
            ...middlewareDocument,
            components: {
              schemas: {
                ...middlewareDocument.components.schemas,
                OpenApiValidationError: { type: "object" },
              },
            },
          }),
        ),
        { validationMiddleware: true },
      ),
    ),
  );

  assert.equal(failure.message, "OpenApiValidationError: Cannot emit this name as a schema export");
});

void test("validation middleware fails generation for an unsupported response schema", () => {
  const failure = Effect.runSync(
    Effect.flip(
      generateZod(
        Effect.runSync(
          decode({
            ...middlewareDocument,
            paths: {
              "/items": {
                get: {
                  operationId: "listItems",
                  responses: {
                    "200": {
                      description: "Items",
                      content: { "application/json": { schema: { if: { type: "string" } } } },
                    },
                  },
                },
              },
            },
          }),
        ),
        { validationMiddleware: true },
      ),
    ),
  );

  assert.equal(
    failure.message,
    "GET /items/responses/200/content/application/json: Unsupported keyword if",
  );
});
