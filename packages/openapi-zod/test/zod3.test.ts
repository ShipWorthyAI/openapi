import { decode } from "@shipworthy/openapi-transformer";
import createClient from "@shipworthy/openapi-fetch";
import { astToString, typescript } from "@shipworthy/openapi-typescript";
import { Effect } from "effect";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { zod } from "../src/index";

const exec = promisify(execFile);
const cli = resolve(import.meta.dirname, "../../openapi-cli/src/bin.ts");

type Document = Parameters<typeof decode>[0];

type Options = {
  readonly zodVersion?: 3 | 4;
  readonly camelCase?: boolean;
  readonly validationMiddleware?: boolean;
  readonly outputPath?: string;
};

interface Validator {
  safeParse(input: unknown):
    | { readonly success: true; readonly data: unknown }
    | {
        readonly success: false;
        readonly error: {
          readonly issues: readonly { readonly path: readonly PropertyKey[]; code: string }[];
        };
      };
}

const require = createRequire(import.meta.url);
const zod3Package = dirname(require.resolve("zod3/package.json"));
const zod4Package = dirname(require.resolve("zod/package.json"));
const info = { title: "Fixture", version: "1" };

function generate(document: Document, options: Options = {}) {
  const generated = zod.generate(Effect.runSync(decode(document)), options);
  assert(Effect.isEffect(generated));
  return generated;
}

function sourceFor(document: Document, options: Options = {}) {
  return Effect.runSync(generate(document, { zodVersion: 3, ...options }));
}

function failure(document: Document, options: Options = {}) {
  return Effect.runSync(Effect.flip(generate(document, { zodVersion: 3, ...options }))).message;
}

/** A directory whose `zod` import resolves to the given major version. */
async function packageDirectory(zodVersion: 3 | 4) {
  const directory = await mkdtemp(resolve(import.meta.dirname, ".generation-"));
  await mkdir(resolve(directory, "node_modules"));

  await symlink(
    zodVersion === 3 ? zod3Package : zod4Package,
    resolve(directory, "node_modules/zod"),
  );

  return directory;
}

async function loadGenerated(source: string, zodVersion: 3 | 4 = 3) {
  const directory = await packageDirectory(zodVersion);
  await writeFile(resolve(directory, "schema.ts"), source);

  const schemas: Record<string, Validator> = await import(
    pathToFileURL(resolve(directory, "schema.ts")).href
  );

  return {
    schemas,
    async dispose() {
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function accepts(validator: Validator | undefined, input: unknown) {
  assert.ok(validator);
  return validator.safeParse(structuredClone(input)).success;
}

function issuesOf(validator: Validator | undefined, input: unknown) {
  assert.ok(validator);
  const result = validator.safeParse(input);
  assert.equal(result.success, false);
  return result.success ? [] : result.error.issues;
}

const parityDocument = {
  openapi: "3.1.0",
  info,
  paths: {
    "/pets": {
      post: {
        operationId: "createPet",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                allOf: [
                  { $ref: "#/components/schemas/Open" },
                  {
                    type: "object",
                    required: ["pet"],
                    properties: { pet: { $ref: "#/components/schemas/Pet" } },
                  },
                ],
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Created",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } },
          },
        },
      },
      get: {
        operationId: "listPets",
        parameters: [
          { name: "limit", in: "query" as const, schema: { type: "integer", minimum: 1 } },
          { name: "status", in: "query" as const, required: true, schema: { type: "string" } },
        ],
        responses: {
          "200": {
            description: "Pets",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["data"],
                  properties: {
                    data: { type: "array", items: { $ref: "#/components/schemas/Pet" } },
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
      Text: { type: "string", minLength: 2, maxLength: 5, pattern: "^[a-z]+$" },
      Email: { type: "string", format: "email" },
      When: { type: "string", format: "date-time" },
      Day: { type: "string", format: "date" },
      Clock: { type: "string", format: "time" },
      Id: { type: "string", format: "uuid" },
      Link: { type: "string", format: "uri" },
      Opaque: { type: "string", format: "int64" },
      Count: { type: "integer", minimum: 0, maximum: 10, multipleOf: 2 },
      Ratio: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
      Flag: { type: "boolean" },
      Nothing: { type: "null" },
      Nullable: { type: ["string", "null"], description: "A name, when known" },
      Status: { type: "string", enum: ["open", "closed"] },
      Mixed: { enum: [1, "a", null, true] },
      Single: { enum: ["only"] },
      Constant: { const: "x" },
      Anything: true,
      Never: false,
      Open: {
        type: "object",
        required: ["a"],
        properties: { a: { type: "string" }, b: { type: "integer", default: 1 } },
      },
      Closed: {
        type: "object",
        additionalProperties: false,
        properties: { a: { type: "string" } },
      },
      Typed: {
        type: "object",
        properties: { a: { type: "string" } },
        additionalProperties: { type: "integer" },
      },
      Patterned: {
        type: "object",
        required: ["id"],
        properties: { id: { type: "string" } },
        patternProperties: { "^x-": { type: "integer" } },
      },
      Keys: {
        type: "object",
        propertyNames: { type: "string", pattern: "^[a-z]+$" },
        minProperties: 1,
        maxProperties: 2,
      },
      Dependent: {
        type: "object",
        dependentRequired: { card: ["holder"] },
        properties: { card: { type: "string" }, holder: { type: "string" } },
      },
      Forbidden: {
        allOf: [
          { type: "object", properties: { name: { type: "string" }, secret: { type: "string" } } },
          { not: { anyOf: [{ required: ["secret"] }] } },
        ],
      },
      RequiredOnly: {
        allOf: [
          { type: "object", properties: { name: { type: "string" } } },
          { required: ["name"] },
        ],
      },
      Tags: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 3 },
      PatternedClosed: {
        type: "object",
        properties: { id: { type: "string" } },
        patternProperties: { "^x-": { type: "string" } },
        additionalProperties: false,
      },
      PatternedTyped: {
        type: "object",
        properties: { id: { type: "string" } },
        patternProperties: { "^x-": { type: "string" } },
        additionalProperties: { type: "integer" },
      },
      Loose: { type: "array" },
      Bounded: { type: "array", minItems: 2, maxItems: 3 },
      BoundedNullable: { type: ["array", "null"], minItems: 1 },
      Unique: { type: "array", items: {}, uniqueItems: true },
      Contains: {
        type: "array",
        items: {},
        contains: { type: "integer" },
        minContains: 2,
        maxContains: 3,
      },
      Pair: {
        type: "array",
        prefixItems: [{ type: "string" }, { type: "integer" }],
        items: false,
      },
      PairRest: {
        type: "array",
        prefixItems: [{ type: "string" }, { type: "integer" }],
        items: { type: "boolean" },
        minItems: 1,
      },
      Either: { anyOf: [{ type: "string" }, { type: "integer" }] },
      Exactly: { oneOf: [{ type: "integer" }, { type: "number", minimum: 5 }] },
      Both: {
        allOf: [
          { $ref: "#/components/schemas/Open" },
          { type: "object", required: ["c"], properties: { c: { type: "boolean" } } },
        ],
      },
      Tree: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string" },
          children: { type: "array", items: { $ref: "#/components/schemas/Tree" } },
        },
      },
      Node: {
        type: "object",
        properties: { edges: { type: "array", items: { $ref: "#/components/schemas/Edge" } } },
      },
      Edge: {
        type: "object",
        required: ["to"],
        properties: { to: { $ref: "#/components/schemas/Node" }, weight: { type: "number" } },
      },
      Frozen: {
        type: "object",
        properties: { id: { type: "string", readOnly: true } },
      },
      Pet: {
        oneOf: [{ $ref: "#/components/schemas/Cat" }, { $ref: "#/components/schemas/Dog" }],
        discriminator: {
          propertyName: "petType",
          mapping: { cat: "#/components/schemas/Cat", dog: "#/components/schemas/Dog" },
        },
      },
      Cat: {
        type: "object",
        required: ["petType", "meow"],
        properties: { petType: { type: "string" }, meow: { type: "boolean" } },
      },
      Dog: {
        type: "object",
        required: ["petType", "bark"],
        properties: { petType: { type: "string" }, bark: { type: "boolean" } },
      },
    },
  },
};

/** `[export, input, whether it is valid]`. Zod 3 and Zod 4 output must both agree. */
const parityCases: ReadonlyArray<readonly [string, unknown, boolean]> = [
  ["Text", "abc", true],
  ["Text", "a", false],
  ["Text", "abcdef", false],
  ["Text", "ABC", false],
  ["Text", 1, false],
  ["Email", "desk@hotel.test", true],
  ["Email", "nope", false],
  ["When", "2026-01-01T10:00:00Z", true],
  ["When", "2026-01-01T10:00:00+02:00", true],
  ["When", "2026-01-01", false],
  ["Day", "2026-01-01", true],
  ["Day", "2026-13-01", false],
  ["Clock", "10:30:00Z", true],
  ["Clock", "10:30", false],
  ["Id", "0b8f6ae8-63a1-4a0c-9d3c-7a3d6c6e3f1a", true],
  ["Id", "nope", false],
  ["Link", "https://example.com/a", true],
  ["Link", "nope", false],
  ["Opaque", "anything", true],
  ["Count", 4, true],
  ["Count", 3, false],
  ["Count", 12, false],
  ["Count", 2.5, false],
  ["Count", "4", false],
  ["Ratio", 0.5, true],
  ["Ratio", 0, false],
  ["Ratio", 1, false],
  ["Flag", false, true],
  ["Flag", "false", false],
  ["Nothing", null, true],
  ["Nothing", 0, false],
  ["Nullable", null, true],
  ["Nullable", "x", true],
  ["Nullable", 1, false],
  ["Status", "open", true],
  ["Status", "other", false],
  ["Mixed", 1, true],
  ["Mixed", "a", true],
  ["Mixed", null, true],
  ["Mixed", true, true],
  ["Mixed", false, false],
  ["Single", "only", true],
  ["Single", "other", false],
  ["Constant", "x", true],
  ["Constant", "y", false],
  ["Anything", { any: ["thing"] }, true],
  ["Never", 1, false],
  ["Open", { a: "x" }, true],
  ["Open", { a: "x", extra: 1 }, true],
  ["Open", { a: "x", b: 1.5 }, false],
  ["Open", {}, false],
  ["Open", [], false],
  ["Closed", { a: "x" }, true],
  ["Closed", {}, true],
  ["Closed", { a: "x", extra: 1 }, false],
  ["Typed", { a: "x", n: 1 }, true],
  ["Typed", { a: "x", n: "1" }, false],
  ["Patterned", { id: "1", "x-rate": 2, other: "kept" }, true],
  ["Patterned", { id: "1", "x-rate": "2" }, false],
  ["Patterned", { "x-rate": 2 }, false],
  ["Keys", { a: 1 }, true],
  ["Keys", {}, false],
  ["Keys", { a: 1, b: 2, c: 3 }, false],
  ["Keys", { A: 1 }, false],
  ["Dependent", {}, true],
  ["Dependent", { holder: "h" }, true],
  ["Dependent", { card: "c", holder: "h" }, true],
  ["Dependent", { card: "c" }, false],
  ["Forbidden", { name: "n" }, true],
  ["Forbidden", { name: "n", secret: "s" }, false],
  ["RequiredOnly", { name: "n" }, true],
  ["RequiredOnly", {}, false],
  ["Tags", ["a"], true],
  ["Tags", [], false],
  ["Tags", ["a", "b", "c", "d"], false],
  ["Tags", ["a", 1], false],
  ["PatternedClosed", { id: "1", "x-trace": "t" }, true],
  ["PatternedClosed", {}, true],
  ["PatternedClosed", { id: "1", "x-trace": 1 }, false],
  ["PatternedClosed", { id: "1", other: "o" }, false],
  ["PatternedTyped", { id: "1", "x-trace": "t", count: 2 }, true],
  ["PatternedTyped", { id: "1", other: "o" }, false],
  ["PatternedTyped", { "x-trace": 1 }, false],
  ["PatternedTyped", { id: 1 }, false],
  ["Bounded", [1, "a"], true],
  ["Bounded", [1], false],
  ["Bounded", [1, 2, 3, 4], false],
  ["BoundedNullable", null, true],
  ["BoundedNullable", [1], true],
  ["BoundedNullable", [], false],
  ["Loose", [1, "a", null], true],
  ["Loose", {}, false],
  ["Unique", [1, "1", { a: [1] }], true],
  [
    "Unique",
    [
      { a: 1, b: 2 },
      { b: 2, a: 1 },
    ],
    false,
  ],
  ["Contains", [1, "a", 2], true],
  ["Contains", [1, "a"], false],
  ["Contains", [1, 2, 3, 4], false],
  ["Pair", [], true],
  ["Pair", ["a"], true],
  ["Pair", ["a", 1], true],
  ["Pair", [1], false],
  ["Pair", ["a", 1, true], false],
  ["PairRest", ["a"], true],
  ["PairRest", ["a", 1, true, false], true],
  ["PairRest", [], false],
  ["PairRest", ["a", 1, "x"], false],
  ["Either", "a", true],
  ["Either", 1, true],
  ["Either", 1.5, false],
  ["Exactly", 3, true],
  ["Exactly", 5.5, true],
  ["Exactly", 5, false],
  ["Exactly", "x", false],
  ["Both", { a: "x", c: true }, true],
  ["Both", { a: "x" }, false],
  ["Both", { c: true }, false],
  ["Tree", { name: "root", children: [{ name: "leaf", children: [] }] }, true],
  ["Tree", { name: "root", children: [{ children: [] }] }, false],
  ["Node", { edges: [{ to: { edges: [] }, weight: 1 }] }, true],
  ["Node", { edges: [{ weight: 1 }] }, false],
  ["Frozen", { id: "1" }, true],
  ["Frozen", { id: 1 }, false],
  ["Pet", { petType: "cat", meow: true }, true],
  ["Pet", { petType: "dog", bark: false }, true],
  ["Pet", { petType: "cat", bark: true }, false],
  ["Pet", { petType: "bird" }, false],
  ["Cat", { petType: "cat", meow: true }, true],
  ["Cat", { petType: "dog", meow: true }, false],
  ["createPetRequestBody", { a: "x", pet: { petType: "dog", bark: true } }, true],
  ["createPetRequestBody", { a: "x", pet: { petType: "dog" } }, false],
  ["createPetRequestBody", { pet: { petType: "dog", bark: true } }, false],
  ["CreatePetRequestBodySchema", { a: "x", pet: { petType: "dog", bark: true } }, true],
  ["CreatePetRequestBodySchema", { a: "x", pet: { petType: "dog" } }, false],
  ["CreatePetResponseSchema", { petType: "cat", meow: true }, true],
  ["CreatePetResponseSchema", { petType: "cat", bark: true }, false],
  ["ListPetsRequestQuerySchema", { status: "open", limit: 2 }, true],
  ["ListPetsRequestQuerySchema", { status: "open", limit: 0 }, false],
  ["ListPetsRequestQuerySchema", { limit: 2 }, false],
  ["ListPetsResponseSchema", { data: [{ petType: "dog", bark: true }] }, true],
  ["ListPetsResponseSchema", { data: [{ petType: "dog" }] }, false],
  ["ListPetsResponseSchema", {}, false],
];

void test("Zod 3 validators accept and reject the same inputs as Zod 4 validators", async () => {
  const zod3 = await loadGenerated(sourceFor(parityDocument), 3);
  const zod4 = await loadGenerated(sourceFor(parityDocument, { zodVersion: 4 }), 4);

  try {
    for (const [name, input, valid] of parityCases) {
      const label = `${name} ${JSON.stringify(input)}`;
      assert.equal(accepts(zod4.schemas[name], input), valid, `zod 4: ${label}`);
      assert.equal(accepts(zod3.schemas[name], input), valid, `zod 3: ${label}`);
    }
  } finally {
    await zod3.dispose();
    await zod4.dispose();
  }
});

void test("Zod 3 output is plain schema expressions that run on Zod 3", async () => {
  const source = sourceFor(parityDocument);
  assert.doesNotMatch(source, /fromJSONSchema|z\.compile|definitions|z\.core|prettifyError/);
  assert.match(source, /import \* as z from "zod";/);
  assert.match(source, /import type \{ components, operations \} from "\.\/types";/);

  assert.match(
    source,
    /export const Open = z\.object\(\{\n {2}a: z\.string\(\),\n {2}b: z\.number\(\)\.int\(\)\.optional\(\),\n\}\)\.passthrough\(\) as z\.ZodTypeAny as z\.ZodType<components\["schemas"\]\["Open"\]>;/,
  );

  assert.match(
    source,
    /export const CreatePetRequestBodySchema = [^;]* as z\.ZodTypeAny as z\.ZodType<NonNullable<operations\["createPet"\]\["requestBody"\]>\["content"\]\["application\/json"\]>;/,
  );

  // The earlier request body name stays as a deprecated alias.
  assert.match(
    source,
    /\/\*\* @deprecated Use `CreatePetRequestBodySchema`\. \*\/\nexport const createPetRequestBody = CreatePetRequestBodySchema;/,
  );

  // A response that only references a component reuses that component's schema.
  assert.match(
    source,
    /export const CreatePetResponseSchema = Pet as z\.ZodTypeAny as z\.ZodType<operations\["createPet"\]\["responses"\]\["201"\]\["content"\]\["application\/json"\]>;/,
  );

  assert.match(
    source,
    /export const ListPetsRequestQuerySchema = z\.object\(\{\n {2}limit: z\.number\(\)\.int\(\)\.min\(1\)\.optional\(\),\n {2}status: z\.string\(\),\n\}\)\.passthrough\(\) as z\.ZodTypeAny as z\.ZodType<NonNullable<operations\["listPets"\]\["parameters"\]\["query"\]>>;/,
  );

  // A component declared earlier is referenced by name, a later or recursive one lazily.
  assert.match(source, /export const Both[^;]*z\.intersection\(\n {2}Open,/);
  assert.match(source, /children: z\.array\(z\.lazy\(\(\) => Tree\)\)\.optional\(\)/);
  assert.match(source, /edges: z\.array\(z\.lazy\(\(\) => Edge\)\)/);
  assert.match(source, /to: Node,/);
  assert.match(source, /z\.string\(\)\.readonly\(\)\.optional\(\)/);
  assert.match(source, /\.describe\("A name, when known"\)/);
  // Only the helpers the expressions call are declared.
  assert.match(source, /function __openapiOneOf\(/);
  assert.match(source, /function __openapiTuple\(/);

  assert.doesNotMatch(
    sourceFor({
      ...parityDocument,
      paths: {},
      components: { schemas: { Flag: { type: "boolean" } } },
    }),
    /function __openapi/,
  );

  const generated = await loadGenerated(source);

  try {
    const open: unknown = generated.schemas.Open;
    assert.ok(open !== null && typeof open === "object" && "_def" in open);
    assert.equal((open._def as { typeName?: string }).typeName, "ZodObject");

    assert.deepEqual(generated.schemas.Open?.safeParse({ a: "x", extra: 1 }), {
      success: true,
      data: { a: "x", extra: 1 },
    });
  } finally {
    await generated.dispose();
  }
});

void test("Zod 3 discriminated unions report the selected branch's issues", async () => {
  const generated = await loadGenerated(sourceFor(parityDocument));

  try {
    const issues = issuesOf(generated.schemas.Pet, { petType: "cat" });

    assert.deepEqual(
      issues.map((issue) => [issue.code, issue.path]),
      [["invalid_type", ["meow"]]],
    );

    const nested = issuesOf(generated.schemas.createPetRequestBody, {
      a: "x",
      pet: { petType: "bird" },
    });

    assert.ok(nested.every((issue) => issue.path[0] === "pet"));
  } finally {
    await generated.dispose();
  }
});

void test("Zod 3 patternProperties apply additionalProperties to the remaining keys", async () => {
  const generated = await loadGenerated(
    sourceFor({
      openapi: "3.1.0",
      info,
      paths: {},
      components: {
        schemas: {
          Headers: {
            type: "object",
            properties: { id: { type: "string" } },
            patternProperties: { "^x-": { type: "string" } },
            additionalProperties: false,
          },
        },
      },
    }),
  );

  try {
    assert.equal(accepts(generated.schemas.Headers, { id: "1", "x-trace": "t" }), true);
    assert.equal(accepts(generated.schemas.Headers, { id: "1", "x-trace": 1 }), false);

    assert.deepEqual(issuesOf(generated.schemas.Headers, { id: "1", other: "o" })[0]?.path, [
      "other",
    ]);
  } finally {
    await generated.dispose();
  }
});

void test("Zod 3 generation rejects what Zod 3 cannot validate", () => {
  const schemaFailure = (schema: Record<string, unknown>) =>
    failure({ openapi: "3.1.0", info, paths: {}, components: { schemas: { Value: schema } } });

  assert.equal(
    schemaFailure({ type: "object", properties: { host: { type: "string", format: "hostname" } } }),
    "Value/properties/host: Zod 3 cannot validate format hostname",
  );

  assert.equal(
    schemaFailure({ const: { nested: true } }),
    "Value: Zod 3 only supports string, number, boolean, and null enum and const values",
  );

  assert.equal(schemaFailure({ type: "string", pattern: "(" }), 'Value: Invalid pattern "("');

  assert.equal(
    schemaFailure({ type: "string", minLength: "1" }),
    "Value: Unsupported keyword value",
  );

  // Keywords neither version supports fail the same way.
  assert.equal(schemaFailure({ if: {} }), "#/components/schemas/Value: Unsupported keyword if");

  assert.equal(
    failure({
      openapi: "3.1.0",
      info,
      paths: {},
      components: { schemas: { __openapiOneOf: { type: "string" } } },
    }),
    "__openapiOneOf: Cannot emit this name as a schema export",
  );
});

void test("each Zod version requires a matching installation at the output", async () => {
  const zod3Directory = await packageDirectory(3);
  const zod4Directory = await packageDirectory(4);

  const document = {
    ...parityDocument,
    paths: {},
    components: { schemas: { Flag: { type: "boolean" } } },
  };

  try {
    const zod3Output = resolve(zod3Directory, "zod-schema.ts");
    const zod4Output = resolve(zod4Directory, "zod-schema.ts");
    assert.match(sourceFor(document, { outputPath: zod3Output }), /export const Flag/);

    assert.match(
      failure(document, { outputPath: zod4Output }),
      /^#: Found zod@4\.\d+\.\d+ at .*node_modules\/zod\/package\.json \(resolved from .*zod-schema\.ts\); zodVersion 3 requires zod@\^3\.23\.8$/,
    );

    assert.match(
      failure(document, { zodVersion: 4, outputPath: zod3Output }),
      /^#: Found zod@3\.23\.8 at .*; require zod@4\.\d+\.\d+\. Set zodVersion to 3 \(--zod-version 3\) to generate Zod 3 validators$/,
    );

    assert.equal(failure(document, { zodVersion: 5 as never }), "#: Invalid generator options");
  } finally {
    await rm(zod3Directory, { recursive: true, force: true });
    await rm(zod4Directory, { recursive: true, force: true });
  }
});

const middlewareDocument = {
  openapi: "3.1.0",
  info,
  paths: {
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
          "4XX": {
            description: "Rejected",
            content: {
              "application/problem+json": {
                schema: {
                  type: "object",
                  required: ["title"],
                  properties: {
                    title: { type: "string" },
                    related_item: { $ref: "#/components/schemas/Related" },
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
      Item: {
        type: "object",
        required: ["item_name"],
        properties: {
          item_name: { type: "string", minLength: 1 },
          parent_item: { $ref: "#/components/schemas/Item" },
        },
      },
      Related: {
        type: "object",
        required: ["related_id"],
        properties: { related_id: { type: "string" } },
      },
    },
  },
};

interface ValidationError extends Error {
  readonly direction: "request" | "response";
  readonly status: number | undefined;
  readonly issues: readonly { readonly path: readonly PropertyKey[] }[];
}

function json(status: number, body: unknown, contentType = "application/json") {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": contentType } });
}

async function middlewareHarness(options: Options) {
  const generated = await loadGenerated(
    sourceFor(middlewareDocument, { ...options, validationMiddleware: true }),
  );

  const schemas: Record<string, unknown> = generated.schemas;

  const ErrorClass = schemas.OpenApiValidationError as abstract new (
    ...args: never[]
  ) => ValidationError;

  const put = (body: unknown, respond: () => Response) => {
    const client = createClient({ baseUrl: "https://api.test", fetch: async () => respond() });

    client.use({
      onRequest: schemas.onRequestValidation as never,
      onResponse: schemas.onResponseValidation as never,
    });

    return client.PUT("/items/{id}" as never, { params: { path: { id: "1" } }, body } as never);
  };

  return { ErrorClass, put, dispose: () => generated.dispose() };
}

void test("Zod 3 validation middleware validates JSON bodies through openapi-fetch", async () => {
  const source = sourceFor(middlewareDocument, { validationMiddleware: true });
  assert.match(source, /"request": \(\) => Item,/);
  assert.match(source, /"application\/problem\+json": __openapiLazy\(\(\) => z\.object\(/);
  assert.match(source, /function __openapiPrettifyError\(error: z\.ZodError\): string/);
  assert.doesNotMatch(source, /__openapiWireComponents|z\.prettifyError/);
  const { ErrorClass, put, dispose } = await middlewareHarness({});

  try {
    const ok = await put({ item_name: "Lamp" }, () => json(200, { item_name: "Lamp" }));
    assert.deepEqual(ok.data, { item_name: "Lamp" });

    await assert.rejects(
      put({ item_name: "Lamp", parent_item: { item_name: "" } }, () => json(200, {})),
      (error: unknown) => {
        assert.ok(error instanceof ErrorClass);
        assert.equal(error.direction, "request");
        assert.deepEqual(error.issues[0]?.path, ["parent_item", "item_name"]);

        assert.match(
          error.message,
          /^Invalid request body for PUT \/items\/\{id\}\n✖ .*\n {2}→ at parent_item\.item_name$/,
        );

        return true;
      },
    );

    await assert.rejects(
      put({ item_name: "Lamp" }, () => json(200, { name: "Lamp" })),
      (error: unknown) =>
        error instanceof ErrorClass && error.direction === "response" && error.status === 200,
    );

    const problem = (body: unknown) => () => json(404, body, "application/problem+json");

    assert.deepEqual((await put({ item_name: "Lamp" }, problem({ title: "Missing" }))).error, {
      title: "Missing",
    });

    await assert.rejects(
      put({ item_name: "Lamp" }, problem({ title: "Missing", related_item: {} })),
      (error: unknown) => error instanceof ErrorClass && error.status === 404,
    );
  } finally {
    await dispose();
  }
});

void test("Zod 3 camelCase validation middleware validates the wire field names", async () => {
  const source = sourceFor(middlewareDocument, { camelCase: true, validationMiddleware: true });
  assert.match(source, /export const Item = z\.object\(\{\n {2}itemName: /);

  // Wire validators are shared, built on first use, and reach each other lazily.
  assert.match(
    source,
    /const __openapiWireComponents: Record<"Item" \| "Related", \(\) => z\.ZodType> = \{\n {2}"Item": __openapiLazy\(\(\) => z\.object\(\{\n {4}item_name: /,
  );

  assert.match(
    source,
    /parent_item: z\.lazy\(\(\) => __openapiWireComponents\.Item\(\)\)\.optional\(\)/,
  );

  assert.match(source, /"request": __openapiWireComponents\.Item,/);
  const { ErrorClass, put, dispose } = await middlewareHarness({ camelCase: true });

  try {
    const ok = await put({ item_name: "Lamp" }, () => json(200, { item_name: "Lamp" }));
    assert.deepEqual(ok.data, { item_name: "Lamp" });

    await assert.rejects(
      put({ itemName: "Lamp" }, () => json(200, { item_name: "Lamp" })),
      (error: unknown) => {
        assert.ok(error instanceof ErrorClass);
        assert.deepEqual(error.issues[0]?.path, ["item_name"]);
        return true;
      },
    );

    await assert.rejects(
      put({ item_name: "Lamp" }, () =>
        json(
          404,
          { title: "Missing", related_item: { relatedId: "1" } },
          "application/problem+json",
        ),
      ),
      (error: unknown) => {
        assert.ok(error instanceof ErrorClass);
        assert.deepEqual(error.issues[0]?.path, ["related_item", "related_id"]);
        return true;
      },
    );
  } finally {
    await dispose();
  }
});

void test("Zod 3 output type-checks against Zod 3 and the generated types", async () => {
  const directory = await packageDirectory(3);

  try {
    await Effect.runPromise(
      Effect.forEach(
        [
          ["plain", parityDocument, false],
          ["middleware", middlewareDocument, true],
        ] as const,
        ([name, document, camelCase]) =>
          Effect.promise(async () => {
            const options = { camelCase, validationMiddleware: camelCase };
            const model = Effect.runSync(decode(document));
            const typed = typescript.generate(model, { camelCase, silent: true });
            const nodes = Effect.isEffect(typed) ? Effect.runSync(typed) : typed;
            await mkdir(resolve(directory, name));

            await writeFile(
              resolve(directory, name, "types.ts"),
              nodes.map((node) => astToString([node])).join("\n"),
            );

            await writeFile(
              resolve(directory, name, "zod-schema.ts"),
              sourceFor(document, options),
            );
          }),
        { discard: true },
      ),
    );

    await writeFile(
      resolve(directory, "consumer.ts"),
      `
      import { Open, Tree, Pet } from "./plain/zod-schema";
      import type { components } from "./plain/types";
      import { Item, OpenApiValidationError, onRequestValidation } from "./middleware/zod-schema";
      const open: components["schemas"]["Open"] = Open.parse({ a: "x" });
      const tree: components["schemas"]["Tree"] = Tree.parse({ name: "root" });
      const pet: components["schemas"]["Pet"] = Pet.parse({ petType: "cat", meow: true });
      const names: string[] = [open.a, tree.name, Item.parse({ itemName: "Lamp" }).itemName];
      const failed = (error: unknown) => error instanceof OpenApiValidationError && error.issues.length;
      void [pet, names, failed, onRequestValidation];
    `,
    );

    const compiler = [
      resolve(import.meta.dirname, "../node_modules/typescript/bin/tsc"),
      resolve(import.meta.dirname, "../../../node_modules/typescript/bin/tsc"),
    ].find((path) => existsSync(path));

    assert.ok(compiler);

    execFileSync(
      process.execPath,
      [
        compiler,
        "--ignoreConfig",
        "--noEmit",
        "--strict",
        "--noUncheckedIndexedAccess",
        "--skipLibCheck",
        "--target",
        "ES2022",
        "--module",
        "ESNext",
        "--moduleResolution",
        "bundler",
        resolve(directory, "consumer.ts"),
      ],
      { stdio: "pipe", encoding: "utf8" },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("openapi generate zod --zod-version 3 writes and checks a Zod 3 module", async () => {
  const directory = await packageDirectory(3);
  const input = resolve(directory, "schema.json");
  const output = resolve(directory, "fixture");
  const args = ["run", cli, "generate", "zod", "-i", input, "-o", output, "--zod-version", "3"];
  await writeFile(input, JSON.stringify(parityDocument));

  try {
    await exec("bun", args);
    const source = await readFile(resolve(output, "zod-schema.ts"), "utf8");

    assert.match(
      source,
      /^\/\*\*\n \* This file was auto-generated by @shipworthy\/openapi-zod\.\n \* Do not make direct changes to the file\.\n \*\n \* @shipworthy\/openapi-zod@\S+:[0-9a-f]{64}\n \* Zod: 3\n \*\/\n\nimport \* as z from "zod";/,
    );

    assert.match(source, /export const Open = z\.object\(/);
    assert.ok(existsSync(resolve(output, "types.ts")));
    await exec("bun", [...args, "--check"]);

    await assert.rejects(
      exec("bun", [
        "run",
        cli,
        "generate",
        "typescript",
        "-i",
        input,
        "-o",
        output,
        "--zod-version",
        "3",
      ]),
      /--zod-version requires zod\./,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
