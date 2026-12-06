import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, type TestContext } from "vitest";
import { serve, workspace } from "./cli.ts";

// The zod generator requires the exact zod version in its peerDependencies.
const peerZod: string = createRequire(import.meta.url)("../../openapi-zod/package.json")
  .peerDependencies.zod;

// The peer range lists one alternative per supported major, such as `^3.23.8 || 4.6.7`.
const requiredZod =
  peerZod
    .split("||")
    .map((alternative) => alternative.trim())
    .find((alternative) => alternative.startsWith("4.")) ?? "";

const stampLine = /^ \* (@shipworthy\/openapi-typescript@\S+:[0-9a-f]{64})$/m;

const pets = (title = "Pets") => ({
  openapi: "3.1.0",
  info: { title, version: "1.0.0" },
  paths: {
    "/pets": {
      get: {
        operationId: "listPets",
        responses: { "200": { description: "OK" } },
      },
    },
  },
});

const arrays = (title = "Arrays") => ({
  openapi: "3.1.0",
  info: { title, version: "1.0.0" },
  paths: {},
  components: {
    schemas: {
      Values: {
        type: "object",
        required: ["numbers"],
        properties: {
          numbers: { type: "array", items: { type: "number" }, minItems: 1, maxItems: 2 },
        },
      },
    },
  },
});

/** snake_case fields, a path parameter, and a JSON request body. */
const reservations = (title = "Reservations") => ({
  openapi: "3.1.0",
  info: { title, version: "1" },
  paths: {
    "/reservations/{reservation_id}": {
      post: {
        operationId: "updateReservation",
        parameters: [
          { name: "reservation_id", in: "path", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/ReservationInput" } },
          },
        },
        responses: {
          "200": {
            description: "OK",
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
      ReservationInput: {
        type: "object",
        required: ["party_size"],
        properties: { party_size: { type: "integer" }, special_requests: { type: "string" } },
      },
      Reservation: {
        type: "object",
        required: ["reservation_id", "party_size"],
        properties: { reservation_id: { type: "string" }, party_size: { type: "integer" } },
      },
    },
  },
});

/** Two operations, each with its own response schema, in OpenAPI 3.0 so bundling upgrades it. */
const catalog = {
  openapi: "3.0.3",
  info: { title: "Catalog", version: "1" },
  paths: {
    "/pets": {
      get: {
        operationId: "listPets",
        responses: {
          "200": {
            description: "OK",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } },
          },
        },
      },
    },
    "/internal": {
      get: {
        operationId: "getInternal",
        responses: {
          "200": {
            description: "OK",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Internal" } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Pet: { type: "object", properties: { name: { type: "string", nullable: true } } },
      Internal: { type: "object", properties: { secret: { type: "string" } } },
    },
  },
};

/** Removes `/internal`; the second action matches nothing, so it warns. */
const catalogOverlay = (title = "Public catalog") => `overlay: 1.1.0
info: { title: Public, version: '1' }
actions:
  - target: "$.paths['/internal']"
    remove: true
  - target: $.components.schemas.Missing
    update: { description: stale }
  - target: $.info.title
    update: ${title}
`;

/** A mapped `oneOf` discriminator over an `allOf` branch. */
const discriminated = {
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
        responses: { "204": { description: "Created" } },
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
        properties: { pet_type: { type: "string" } },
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

const header = (name: string, camelCase = false) =>
  new RegExp(
    `^/\\*\\*\\n \\* This file was auto-generated by ${name}\\.\\n \\* Do not make direct changes to the file\\.\\n \\*\\n \\* ${name}@\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?:[0-9a-f]{64}\\n${camelCase ? " \\* Field casing: camelCase\\n" : ""} \\*/\\n\\n`,
  );

function setup(context: TestContext, spec: object = pets()) {
  const cli = workspace(context);

  const write = (file: string, value: object) =>
    writeFileSync(join(cli.dir, file), JSON.stringify(value));

  write("a.json", spec);

  return {
    ...cli,
    write,
    read: (file: string) => readFileSync(join(cli.dir, file), "utf8"),
    exists: (file: string) => existsSync(join(cli.dir, file)),
    files: (directory: string) => readdirSync(join(cli.dir, directory)).sort(),
    /** Every file in `directory` with its contents. */
    snapshot: (directory: string) =>
      Object.fromEntries(
        readdirSync(join(cli.dir, directory))
          .sort()
          .map((file) => [file, readFileSync(join(cli.dir, directory, file), "utf8")]),
      ),
  };
}

test("writes every plugin's files into one directory with camelCase and wire types", async (context) => {
  const { expect } = context;
  const cli = setup(context, reservations());

  const args = ["-i", "a.json", "-o", "out/reservations", "--camel-case", "--wire-types"];
  await cli.ok("generate", "zod", "tanstack-query", ...args);

  expect(cli.files("out/reservations")).toEqual([
    "client.ts",
    "types.ts",
    "wire-types.ts",
    "zod-schema.ts",
  ]);

  const types = cli.read("out/reservations/types.ts");
  expect(types).toMatch(header("@shipworthy/openapi-typescript", true));
  expect(types).toContain("partySize: number;");
  expect(types).not.toContain("party_size");

  const wire = cli.read("out/reservations/wire-types.ts");
  expect(wire).toMatch(header("@shipworthy/openapi-typescript"));
  expect(wire).toContain("party_size: number;");
  expect(wire).not.toContain("partySize");
  expect(wire).not.toContain("Field casing");

  const zod = cli.read("out/reservations/zod-schema.ts");
  expect(zod).toMatch(header("@shipworthy/openapi-zod", true));
  expect(zod).toContain('"partySize"');
  expect(zod).toContain('"specialRequests"');
  expect(zod).not.toContain("party_size");
  expect(zod).not.toContain("special_requests");

  const client = cli.read("out/reservations/client.ts");
  expect(client).toMatch(header("@shipworthy/openapi-tanstack-query", true));
  expect(client).toContain("export const createReservationsApiClient");
  expect(client).toContain("createApiClient<paths>({ ...options, caseMapping })");
  expect(client).toMatch(/"party_size": \{\s*"name": "partySize"/);
});

test("plugin order and duplicates do not change the output", async (context) => {
  const { expect } = context;
  const cli = setup(context, reservations());

  const orders = [
    ["zod", "tanstack-query"],
    ["tanstack-query", "zod"],
    ["zod", "zod", "tanstack-query"],
  ];

  await Promise.all(
    orders.map((plugins, index) =>
      cli.ok("generate", ...plugins, "-i", "a.json", "-o", `out/${index}/reservations`),
    ),
  );

  const [first, ...rest] = orders.map((_, index) => cli.snapshot(`out/${index}/reservations`));
  expect(Object.keys(first ?? {})).toEqual(["client.ts", "types.ts", "zod-schema.ts"]);
  for (const snapshot of rest) expect(snapshot).toEqual(first);
});

test("plugins sharing one model do not see each other's changes to it", async (context) => {
  const { expect } = context;
  const cli = setup(context, discriminated);

  await Promise.all([
    cli.ok("generate", "typescript", "zod", "-i", "a.json", "-o", "out/both"),
    cli.ok("generate", "zod", "-i", "a.json", "-o", "out/zod"),
  ]);

  const zod = cli.read("out/zod/zod-schema.ts");
  expect(cli.read("out/both/zod-schema.ts")).toBe(zod);
  // The typescript plugin adds discriminator enums to its own copy of the model only.
  expect(cli.read("out/zod/types.ts")).toContain("added by openapi-typescript");
  expect(zod).not.toContain("added by openapi-typescript");
});

test("--validation-middleware adds openapi-fetch middleware to plugins that support it", async (context) => {
  const { expect } = context;
  const cli = setup(context, reservations());

  const run = (output: string, ...args: string[]) =>
    cli.ok("generate", ...args, "-i", "a.json", "-o", `out/${output}`);

  await Promise.all([
    run("plain", "zod", "standard-schema"),
    run("both", "zod", "standard-schema", "--validation-middleware"),
    run("zod", "zod", "--validation-middleware"),
    run("typescript", "typescript", "--validation-middleware"),
  ]);

  const read = (output: string, file: string) => cli.read(`out/${output}/${file}`);

  for (const file of ["zod-schema.ts", "standard-schema.ts"]) {
    expect(read("plain", file)).not.toContain("onRequestValidation");
    expect(read("both", file)).toContain("export async function onRequestValidation(");
    expect(read("both", file)).toContain("export async function onResponseValidation(");
  }

  expect(read("zod", "zod-schema.ts")).toBe(read("both", "zod-schema.ts"));
  expect(cli.files("out/zod")).toEqual(["types.ts", "zod-schema.ts"]);
  // typescript has no middleware, so the flag changes nothing.
  expect(cli.files("out/typescript")).toEqual(["types.ts"]);
  expect(read("typescript", "types.ts")).toBe(read("plain", "types.ts"));
  expect(read("both", "types.ts")).toBe(read("plain", "types.ts"));
});

test("runs all four plugins in one invocation", async (context) => {
  const { expect } = context;
  const cli = setup(context, reservations());

  await cli.ok(
    "generate",
    "typescript",
    "zod",
    "tanstack-query",
    "standard-schema",
    "-i",
    "a.json",
    "-o",
    "out/reservations",
    "--camel-case",
    "--wire-types",
  );

  expect(cli.files("out/reservations")).toEqual([
    "client.ts",
    "standard-schema.ts",
    "types.ts",
    "wire-types.ts",
    "zod-schema.ts",
  ]);

  const standardSchema = cli.read("out/reservations/standard-schema.ts");
  expect(standardSchema).toMatch(header("@shipworthy/openapi-standard-schema", true));
  expect(standardSchema).toContain('"partySize"');
  expect(standardSchema).not.toContain("party_size");
});

test("--name overrides the client prefix derived from the output directory", async (context) => {
  const { expect } = context;
  const cli = setup(context);

  await cli.ok("generate", "tanstack-query", "-i", "a.json", "-o", "out/pets", "--name", "my-pets");
  expect(cli.files("out/pets")).toEqual(["client.ts", "types.ts"]);
  expect(cli.read("out/pets/client.ts")).toContain("export const createMyPetsApiClient");

  expect(
    await cli.fails("generate", "tanstack-query", "-i", "a.json", "-o", "out/1st.api"),
  ).toContain('Cannot derive a client name from the output directory "1st.api". Pass --name.');

  expect(
    await cli.fails("generate", "tanstack-query", "-i", "a.json", "-o", "out/x", "--name", "1st"),
  ).toContain("--name must start with a letter");

  expect(cli.exists("out/1st.api")).toBe(false);
  expect(cli.exists("out/x")).toBe(false);
});

test("rejects invalid combinations before writing anything", async (context) => {
  const { expect } = context;
  const cli = setup(context);

  const cases: ReadonlyArray<readonly [ReadonlyArray<string>, string]> = [
    [
      ["typescript", "graphql", "-o", "out/pets"],
      "Unknown plugin: graphql. Available plugins: standard-schema, tanstack-query, typescript, zod.",
    ],
    [["typescript", "-o", "out/pets", "--wire-types"], "--wire-types requires --camel-case."],
    [
      ["standard-schema", "-o", "out/pets", "--camel-case", "--wire-types"],
      "--wire-types requires typescript, zod, or tanstack-query.",
    ],
    [["typescript", "--check"], "--check requires --output."],
    [
      ["typescript", "-o", "out/pets", "--remove-unused-components"],
      "--remove-unused-components requires --overlay.",
    ],
    [["zod"], "--output is required when generating more than one file."],
    [
      ["typescript", "--camel-case", "--wire-types"],
      "--output is required when generating more than one file.",
    ],
    [
      ["typescript", "-o", "out/pets/types.ts"],
      "--output must be a directory. Each plugin writes its own file inside it.",
    ],
    [
      ["standard-schema", "-o", "out/pets/schema.json"],
      "--output must be a directory. Each plugin writes its own file inside it.",
    ],
    [
      ["tanstack-query", "-o", "out/my.pets"],
      'Cannot derive a client name from the output directory "my.pets". Pass --name.',
    ],
  ];

  const errors = await Promise.all(
    cases.map(([args]) => cli.fails("generate", ...args, "-i", "a.json")),
  );

  for (const [index, [, message]] of cases.entries()) expect(errors[index]).toContain(message);
  expect(cli.exists("out")).toBe(false);
});

test("rejects unknown flags and requires at least one plugin", async (context) => {
  const { expect } = context;
  const cli = setup(context);

  expect(await cli.fails("generate", "typescript", "--unknown-option")).toMatch(/unknown-option/);
  expect(await cli.fails("generate", "-i", "a.json")).toMatch(/plugins/);
  expect(await cli.fails("generate", "yaml", "-i", "a.json")).toContain("Unknown plugin: yaml.");
});

test("accepts flags before, between, and after plugin names", async (context) => {
  const { expect } = context;
  const cli = setup(context);

  await cli.ok("generate", "-i", "a.json", "zod", "-o", "out/a/pets", "tanstack-query");

  await cli.ok(
    "generate",
    "zod",
    "--camel-case",
    "tanstack-query",
    "-i",
    "a.json",
    "-o",
    "out/b/pets",
  );

  await cli.ok(
    "generate",
    "-o",
    "out/c/pets",
    "-i",
    "a.json",
    "--camel-case",
    "zod",
    "tanstack-query",
  );

  for (const directory of ["out/a/pets", "out/b/pets", "out/c/pets"]) {
    expect(cli.files(directory)).toEqual(["client.ts", "types.ts", "zod-schema.ts"]);
  }

  expect(cli.read("out/b/pets/types.ts")).toEqual(cli.read("out/c/pets/types.ts"));
});

test("writes a single file to stdout when --output is omitted", async (context) => {
  const { expect } = context;
  const cli = setup(context);

  const [stdin, standardSchema, zod] = await Promise.all([
    cli.run(["generate", "typescript"], { stdin: JSON.stringify(pets()) }),
    cli.ok("generate", "standard-schema", "-i", "a.json"),
    cli.fails("generate", "zod", "-i", "a.json"),
  ]);

  await cli.ok("generate", "typescript", "-i", "a.json", "-o", "out/pets");

  expect(stdin.success, stdin.stderr).toBe(true);
  expect(stdin.stdout).toMatch(header("@shipworthy/openapi-typescript"));
  // Nothing but the file: the stamp does not depend on where the document came from.
  expect(stdin.stdout).toBe(cli.read("out/pets/types.ts"));
  expect(standardSchema).toMatch(header("@shipworthy/openapi-standard-schema"));
  expect(standardSchema).not.toContain("→");
  expect(zod).toContain("--output is required when generating more than one file.");
});

test("logs one line per written file, sorted by name", async (context) => {
  const { expect } = context;
  const cli = setup(context);

  const output = await cli.ok(
    "generate",
    "zod",
    "tanstack-query",
    "-i",
    "a.json",
    "-o",
    "out/pets",
  );

  const href = pathToFileURL(join(cli.dir, "a.json")).href;
  const lines = output.trimEnd().split("\n");
  expect(lines).toHaveLength(3);

  for (const [index, file] of ["client.ts", "types.ts", "zod-schema.ts"].entries()) {
    expect(lines[index]).toMatch(/ \[[\d.]+m?s\]$/);
    expect(lines[index]?.replace(/ \[[\d.]+m?s\]$/, "")).toBe(`${href} → out/pets/${file}`);
  }
});

test("--check compares every file without writing", async (context) => {
  const { expect } = context;
  const cli = setup(context);
  const args = ["generate", "zod", "tanstack-query", "-i", "a.json", "-o", "out/pets"];
  await cli.ok(...args);
  const generated = cli.snapshot("out/pets");

  expect(await cli.ok(...args, "--check")).toBe("");
  expect(cli.snapshot("out/pets")).toEqual(generated);

  writeFileSync(join(cli.dir, "out/pets/types.ts"), `${generated["types.ts"]}// edited\n`);
  rmSync(join(cli.dir, "out/pets/zod-schema.ts"));

  expect(await cli.fails(...args, "--check")).toMatch(
    /Generated files are not up-to-date: types\.ts, zod-schema\.ts$/m,
  );

  expect(cli.files("out/pets")).toEqual(["client.ts", "types.ts"]);
  expect(cli.read("out/pets/types.ts")).toBe(`${generated["types.ts"]}// edited\n`);

  await cli.ok(...args);
  cli.write("a.json", pets("More pets"));

  expect(await cli.fails(...args, "--check")).toMatch(
    /Generated files are not up-to-date: client\.ts, types\.ts, zod-schema\.ts$/m,
  );

  expect(cli.snapshot("out/pets")).toEqual(generated);
});

test("writes nothing when any generator fails", async (context) => {
  const { expect } = context;
  const cli = setup(context);
  const spec = pets();

  cli.write("a.json", {
    ...spec,
    paths: { "/pets": { get: { responses: spec.paths["/pets"].get.responses } } },
  });

  expect(
    await cli.fails("generate", "typescript", "tanstack-query", "-i", "a.json", "-o", "out/x"),
  ).toContain("Missing operationId");

  expect(cli.exists("out/x")).toBe(false);
});

test("loads the document once however many plugins run", async (context) => {
  const { expect } = context;
  const cli = setup(context);
  let requests = 0;

  const url = await serve(context, (request, response) => {
    if (request.url === "/openapi.json") requests += 1;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(pets()));
  });

  await cli.ok("generate", "typescript", "-i", `${url}/openapi.json`, "-o", "out/one");
  const single = requests;
  requests = 0;

  await cli.ok(
    "generate",
    "typescript",
    "zod",
    "tanstack-query",
    "standard-schema",
    "-i",
    `${url}/openapi.json`,
    "-o",
    "out/pets",
  );

  expect(requests).toBeLessThanOrEqual(2);
  expect(requests).toBe(single);

  expect(cli.files("out/pets")).toEqual([
    "client.ts",
    "standard-schema.ts",
    "types.ts",
    "zod-schema.ts",
  ]);
});

test("type flags reach types.ts when another plugin produces it", async (context) => {
  const { expect } = context;
  const cli = setup(context, arrays());

  await Promise.all([
    cli.ok("generate", "zod", "-i", "a.json", "-o", "out/zod", "--no-array-length"),
    cli.ok("generate", "tanstack-query", "-i", "a.json", "-o", "out/pets", "--root-types"),
    cli.ok("generate", "zod", "-i", "a.json", "-o", "out/default"),
  ]);

  expect(cli.read("out/zod/types.ts")).toContain("numbers: number[];");
  expect(cli.read("out/default/types.ts")).toMatch(/numbers: \[\s*number/);

  expect(cli.read("out/pets/types.ts")).toContain(
    'export type Values = components["schemas"]["Values"];',
  );
});

test("type flags reach wire-types.ts", async (context) => {
  const { expect } = context;
  const cli = setup(context, reservations());

  await cli.ok(
    "generate",
    "tanstack-query",
    "-i",
    "a.json",
    "-o",
    "out/reservations",
    "--camel-case",
    "--wire-types",
    "--root-types",
    "--export-type",
  );

  const wire = cli.read("out/reservations/wire-types.ts");
  expect(wire).toContain("party_size: number;");
  expect(wire).toContain("export type components = {");

  expect(wire).toContain('export type Reservation = components["schemas"]["Reservation"];');

  expect(wire).toContain('export type UpdateReservation = operations["updateReservation"];');
});

test("stamps do not depend on where the document lives", async (context) => {
  const { expect } = context;
  const cli = setup(context);
  await cli.ok("generate", "typescript", "-i", "a.json", "-o", "out/a");
  mkdirSync(join(cli.dir, "elsewhere"));
  cpSync(join(cli.dir, "a.json"), join(cli.dir, "elsewhere/b.json"));
  await cli.ok("generate", "typescript", "-i", join(cli.dir, "elsewhere/b.json"), "-o", "out/b");
  expect(cli.read("out/b/types.ts")).toBe(cli.read("out/a/types.ts"));

  cli.write("a.json", pets("More pets"));
  await cli.ok("generate", "typescript", "-i", "a.json", "-o", "out/c");

  expect(stampLine.exec(cli.read("out/c/types.ts"))?.[1]).not.toBe(
    stampLine.exec(cli.read("out/a/types.ts"))?.[1],
  );
});

test("--camel-case changes the stamp; wire-types.ts keeps the plain one", async (context) => {
  const { expect } = context;
  const cli = setup(context, reservations());
  const stamp = (file: string) => stampLine.exec(cli.read(file))?.[1];
  await cli.ok("generate", "tanstack-query", "-i", "a.json", "-o", "out/pets");
  const plain = stamp("out/pets/types.ts");
  expect(cli.read("out/pets/types.ts")).toContain("party_size: number;");
  expect(cli.read("out/pets/client.ts")).not.toContain("caseMapping");

  await cli.ok(
    "generate",
    "tanstack-query",
    "-i",
    "a.json",
    "-o",
    "out/pets",
    "--camel-case",
    "--wire-types",
  );

  expect(cli.read("out/pets/types.ts")).toContain("partySize: number;");
  expect(stamp("out/pets/types.ts")).not.toBe(plain);
  expect(stamp("out/pets/wire-types.ts")).toBe(plain);
  expect(cli.read("out/pets/client.ts")).toContain("caseMapping");

  await cli.ok("generate", "tanstack-query", "-i", "a.json", "-o", "out/pets");
  expect(cli.read("out/pets/types.ts")).toContain("party_size: number;");
  expect(stamp("out/pets/types.ts")).toBe(plain);
});

test("zod reports the version resolved from its output directory", async (context) => {
  const { expect } = context;
  const cli = setup(context, arrays("Wrong Zod"));
  const packageDirectory = join(cli.dir, "out/pets/node_modules/zod");
  mkdirSync(packageDirectory, { recursive: true });

  writeFileSync(
    join(packageDirectory, "package.json"),
    JSON.stringify({ name: "zod", version: "3.25.76", main: "index.cjs" }),
  );

  writeFileSync(join(packageDirectory, "index.cjs"), "module.exports = {};\n");

  const error = await cli.fails("generate", "zod", "-i", "a.json", "-o", "out/pets");
  expect(error).toContain("Found zod@3.25.76");
  expect(error).toContain("out/pets/node_modules/zod/package.json");
  expect(error).toContain(`require zod@${requiredZod}`);
  expect(cli.files("out/pets")).toEqual(["node_modules"]);
});

test("--overlay generates from the overlaid document and warns on stderr", async (context) => {
  const { expect } = context;
  const cli = setup(context, catalog);
  writeFileSync(join(cli.dir, "public.overlay.yaml"), catalogOverlay());
  const args = ["-i", "a.json", "--overlay", "public.overlay.yaml"];

  const [plain, overlaid, pruned] = await Promise.all([
    cli.run(["generate", "typescript", "tanstack-query", "-i", "a.json", "-o", "out/plain/pets"]),
    cli.run(["generate", "typescript", "tanstack-query", ...args, "-o", "out/overlaid/pets"]),
    cli.run([
      "generate",
      "typescript",
      "tanstack-query",
      ...args,
      "--remove-unused-components",
      "-o",
      "out/pruned/pets",
    ]),
  ]);

  for (const result of [plain, overlaid, pruned]) expect(result.success, result.stderr).toBe(true);

  expect(cli.read("out/plain/pets/client.ts")).toContain("getInternal");
  expect(cli.read("out/plain/pets/types.ts")).toContain('"/internal"');
  expect(plain.stderr).toBe("");

  const warning =
    "WARNING Overlay action 2 ($.components.schemas.Missing): Target matched no nodes";

  for (const [result, directory] of [
    [overlaid, "out/overlaid/pets"],
    [pruned, "out/pruned/pets"],
  ] as const) {
    expect(result.stderr).toContain(warning);
    expect(result.stdout).not.toContain("WARNING");
    expect(cli.read(`${directory}/client.ts`)).not.toContain("getInternal");
    expect(cli.read(`${directory}/client.ts`)).toContain("listPets");
    expect(cli.read(`${directory}/types.ts`)).not.toContain('"/internal"');
  }

  // Without pruning, the schema only /internal used is still generated.
  expect(cli.read("out/overlaid/pets/types.ts")).toContain("Internal:");
  expect(cli.read("out/pruned/pets/types.ts")).not.toContain("Internal:");
  expect(cli.read("out/pruned/pets/types.ts")).toContain("Pet:");

  const href = (file: string) => pathToFileURL(join(cli.dir, file)).href;

  expect(overlaid.stdout).toContain(
    `${href("a.json")} + ${href("public.overlay.yaml")} → out/overlaid/pets/types.ts`,
  );
});

test("--overlay output matches generating from the overlay command's file", async (context) => {
  const { expect } = context;
  const cli = setup(context, catalog);
  writeFileSync(join(cli.dir, "public.overlay.yaml"), catalogOverlay());
  const flags = ["--overlay", "public.overlay.yaml", "--remove-unused-components"];

  await cli.ok("overlay", "a.json", ...flags, "-o", "overlaid.json");

  await Promise.all([
    cli.ok("generate", "zod", "tanstack-query", "-i", "overlaid.json", "-o", "out/two-step/pets"),
    cli.ok(
      "generate",
      "zod",
      "tanstack-query",
      "-i",
      "a.json",
      ...flags,
      "-o",
      "out/one-step/pets",
    ),
  ]);

  // Stamps hash the overlaid document, so they match the two-step workflow's.
  expect(cli.snapshot("out/one-step/pets")).toEqual(cli.snapshot("out/two-step/pets"));
});

test("--check compares against output generated with the same overlay", async (context) => {
  const { expect } = context;
  const cli = setup(context, catalog);
  writeFileSync(join(cli.dir, "public.overlay.yaml"), catalogOverlay());

  const args = [
    "generate",
    "tanstack-query",
    "-i",
    "a.json",
    "--overlay",
    "public.overlay.yaml",
    "-o",
    "out/pets",
  ];

  await cli.ok(...args);
  const generated = cli.snapshot("out/pets");
  expect(await cli.ok(...args, "--check")).toBe("");

  writeFileSync(join(cli.dir, "public.overlay.yaml"), catalogOverlay("Renamed catalog"));

  expect(await cli.fails(...args, "--check")).toMatch(
    /Generated files are not up-to-date: client\.ts, types\.ts$/m,
  );

  expect(cli.snapshot("out/pets")).toEqual(generated);
});

test("--overlay applies to a schema read from stdin", async (context) => {
  const { expect } = context;
  const cli = setup(context, catalog);
  writeFileSync(join(cli.dir, "public.overlay.yaml"), catalogOverlay());
  const flags = ["--overlay", "public.overlay.yaml", "--remove-unused-components"];

  const [stdin] = await Promise.all([
    cli.run(["generate", "typescript", ...flags], { stdin: JSON.stringify(catalog) }),
    cli.ok("generate", "typescript", "-i", "a.json", ...flags, "-o", "out/pets"),
  ]);

  expect(stdin.success, stdin.stderr).toBe(true);
  expect(stdin.stderr).toContain("WARNING Overlay action 2");
  expect(stdin.stdout).not.toContain("Internal:");
  expect(stdin.stdout).toBe(cli.read("out/pets/types.ts"));
});

test("--help documents --overlay and --remove-unused-components", async (context) => {
  const { expect } = context;
  const cli = setup(context);
  const help = await cli.ok("generate", "--help");
  expect(help).toContain("--overlay");
  expect(help).toContain("--remove-unused-components");
});
