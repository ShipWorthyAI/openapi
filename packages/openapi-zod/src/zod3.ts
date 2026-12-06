import { ParsedSchema } from "@shipworthy/openapi-transformer";
import { Array, Effect, Formatter, Predicate, Record, Schema, String, pipe } from "effect";
import { ZodGenerationError } from "./errors.ts";
import { indent } from "./middleware.ts";
import { definitionName } from "./refs.ts";

/** A runtime function the generated Zod 3 module declares when an expression calls it. */
export type Zod3Helper =
  | "addIssues"
  | "oneOf"
  | "tuple"
  | "patternProperties"
  | "objectGuards"
  | "arrayGuards";

export interface Zod3Context {
  /** Source that evaluates to the validator of the component schema `name`. */
  readonly ref: (name: string) => string;
  /** Collects the helpers the emitted expressions call. */
  readonly helpers: Set<Zod3Helper>;
}

const helperSources: Record<Zod3Helper, string> = {
  addIssues: `function __openapiAddIssues(
  context: z.RefinementCtx,
  issues: readonly z.ZodIssue[],
  prefix: ReadonlyArray<string | number>,
) {
  for (const issue of issues) context.addIssue({ ...issue, path: [...prefix, ...issue.path] });
}`,
  oneOf: `function __openapiOneOf(options: readonly z.ZodTypeAny[]) {
  return z.unknown().transform((input, context) => {
    const errors: z.ZodError[] = [];
    const matches: unknown[] = [];

    for (const option of options) {
      const parsed = option.safeParse(input);
      if (parsed.success) matches.push(parsed.data);
      else errors.push(parsed.error);
    }

    if (matches.length === 1) return matches[0];

    if (matches.length === 0) {
      context.addIssue({ code: "invalid_union", unionErrors: errors });
    } else {
      context.addIssue({
        code: "custom",
        message: \`Invalid input: expected exactly one matching schema, found \${matches.length}\`,
      });
    }

    return z.NEVER;
  });
}`,
  tuple: `function __openapiTuple(
  schema: z.ZodTypeAny,
  items: readonly z.ZodTypeAny[],
  rest: z.ZodTypeAny | undefined,
) {
  return schema.superRefine((value: unknown[], context) => {
    value.forEach((item, index) => {
      const validator = items[index] ?? rest;

      if (validator === undefined) {
        if (index === items.length)
          context.addIssue({
            code: "too_big",
            type: "array",
            maximum: items.length,
            inclusive: true,
          });

        return;
      }

      const parsed = validator.safeParse(item);
      if (!parsed.success) __openapiAddIssues(context, parsed.error.issues, [index]);
    });
  });
}`,
  patternProperties: `function __openapiPatternProperties(
  schema: z.ZodTypeAny,
  patterns: ReadonlyArray<readonly [RegExp, z.ZodTypeAny]>,
  known: readonly string[],
  additional: z.ZodTypeAny | undefined,
) {
  return schema.superRefine((value: Record<string, unknown>, context) => {
    for (const key of Object.keys(value)) {
      const validators: z.ZodTypeAny[] = [];

      for (const [pattern, validator] of patterns) {
        if (pattern.test(key)) validators.push(validator);
      }

      if (validators.length === 0 && additional !== undefined && !known.includes(key))
        validators.push(additional);

      for (const validator of validators) {
        const parsed = validator.safeParse(value[key]);
        if (!parsed.success) __openapiAddIssues(context, parsed.error.issues, [key]);
      }
    }
  });
}`,
  objectGuards: `function __openapiObjectGuards(
  schema: z.ZodTypeAny,
  propertyNames: z.ZodTypeAny | undefined,
  minProperties: number | undefined,
  maxProperties: number | undefined,
) {
  return schema.superRefine((value: Record<string, unknown>, context) => {
    const keys = Object.keys(value);

    if (minProperties !== undefined && keys.length < minProperties)
      context.addIssue({
        code: "custom",
        message: \`Object must contain at least \${minProperties} properties\`,
      });

    if (maxProperties !== undefined && keys.length > maxProperties)
      context.addIssue({
        code: "custom",
        message: \`Object must contain at most \${maxProperties} properties\`,
      });

    if (propertyNames === undefined) return;

    for (const key of keys) {
      const parsed = propertyNames.safeParse(key);
      if (!parsed.success) __openapiAddIssues(context, parsed.error.issues, [key]);
    }
  });
}`,
  arrayGuards: `function __openapiCanonicalKey(value: unknown, seen: Set<unknown>): string | undefined {
  if (value === null) return "z";

  if (typeof value !== "object") {
    if (typeof value === "number" && Number.isNaN(value)) return undefined;
    const raw = String(value);
    return \`\${(typeof value).charAt(0)}\${raw.length}:\${raw}\`;
  }

  if (seen.has(value)) return undefined;
  seen.add(value);

  try {
    const parts: string[] = [];

    const entries: ReadonlyArray<readonly [string, unknown]> = Array.isArray(value)
      ? value.map((item: unknown) => ["", item] as const)
      : Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    for (const [name, item] of entries) {
      const key = __openapiCanonicalKey(item, seen);
      if (key === undefined) return undefined;
      parts.push(\`\${name.length}:\${name}=\${key}\`);
    }

    return \`\${Array.isArray(value) ? "a" : "o"}\${parts.length}:[\${parts.join(",")}]\`;
  } finally {
    seen.delete(value);
  }
}

function __openapiArrayGuards(
  schema: z.ZodTypeAny,
  uniqueItems: boolean,
  contains: z.ZodTypeAny | undefined,
  minContains: number,
  maxContains: number | undefined,
) {
  return schema.superRefine((items: unknown[], context) => {
    if (uniqueItems) {
      const firstSeen = new Map<string, number>();

      items.forEach((item, index) => {
        const key = __openapiCanonicalKey(item, new Set());
        if (key === undefined) return;
        const first = firstSeen.get(key);

        if (first === undefined) {
          firstSeen.set(key, index);
          return;
        }

        context.addIssue({
          code: "custom",
          message: \`Array items must be unique: element at index \${index} duplicates the one at index \${first}\`,
          path: [index],
        });
      });
    }

    if (contains === undefined) return;
    const matches = items.filter((item) => contains.safeParse(item).success).length;

    if (matches < minContains)
      context.addIssue({
        code: "custom",
        message: \`Array must contain at least \${minContains} matching element(s); found \${matches}\`,
      });

    if (maxContains !== undefined && matches > maxContains)
      context.addIssue({
        code: "custom",
        message: \`Array must contain at most \${maxContains} matching element(s); found \${matches}\`,
      });
  });
}`,
};

/** Helpers that call `__openapiAddIssues`. */
const addIssuesCallers = new Set<Zod3Helper>(["tuple", "patternProperties", "objectGuards"]);

const helperOrder: readonly Zod3Helper[] = [
  "addIssues",
  "oneOf",
  "tuple",
  "patternProperties",
  "objectGuards",
  "arrayGuards",
];

/** Module-local names the Zod 3 helpers declare, which component exports must not reuse. */
export const zod3HelperNames = [
  "__openapiAddIssues",
  "__openapiOneOf",
  "__openapiTuple",
  "__openapiPatternProperties",
  "__openapiObjectGuards",
  "__openapiCanonicalKey",
  "__openapiArrayGuards",
] as const;

/** Declarations of the helpers `used` needs, in a stable order. */
export function zod3HelperSources(used: ReadonlySet<Zod3Helper>): readonly string[] {
  const needsAddIssues = Array.some(Array.fromIterable(used), (helper) =>
    addIssuesCallers.has(helper),
  );

  return pipe(
    helperOrder,
    Array.filter((helper) => used.has(helper) || (helper === "addIssues" && needsAddIssues)),
    Array.map((helper) => helperSources[helper]),
  );
}

/** Reports the selected branch's issues for a discriminated union, as Zod 3 issues. */
export const zod3DiscriminatorIssueHelper = `function __openapiDiscriminatorIssues(
  schema: z.ZodTypeAny,
  propertyName: string,
  branchCount: number,
  branchIndices: ReadonlyMap<string, number>,
) {
  return z.unknown().transform((input, context) => {
    const parsed = schema.safeParse(input);
    if (parsed.success) return parsed.data;

    const tag: unknown =
      typeof input === "object" && input !== null ? Reflect.get(input, propertyName) : undefined;
    const index = typeof tag === "string" ? branchIndices.get(tag) : undefined;

    for (const issue of parsed.error.issues) {
      const selected =
        index !== undefined &&
        issue.code === "invalid_union" &&
        issue.path.length === 0 &&
        issue.unionErrors.length === branchCount
          ? issue.unionErrors[index]
          : undefined;

      if (selected && selected.issues.length > 0) {
        for (const detail of selected.issues) context.addIssue({ ...detail });
      } else {
        context.addIssue({ ...issue });
      }
    }

    return z.NEVER;
  });
}`;

/** The keywords the emitter reads from a normalized schema. Other keys are annotations. */
const Keywords = Schema.Struct({
  $ref: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  enum: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  const: Schema.optionalKey(Schema.Unknown),
  not: Schema.optionalKey(ParsedSchema),
  allOf: Schema.optionalKey(Schema.Array(ParsedSchema)),
  anyOf: Schema.optionalKey(Schema.Array(ParsedSchema)),
  oneOf: Schema.optionalKey(Schema.Array(ParsedSchema)),
  properties: Schema.optionalKey(Schema.Record(Schema.String, ParsedSchema)),
  patternProperties: Schema.optionalKey(Schema.Record(Schema.String, ParsedSchema)),
  additionalProperties: Schema.optionalKey(ParsedSchema),
  propertyNames: Schema.optionalKey(ParsedSchema),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
  minProperties: Schema.optionalKey(Schema.Finite),
  maxProperties: Schema.optionalKey(Schema.Finite),
  prefixItems: Schema.optionalKey(Schema.Array(ParsedSchema)),
  items: Schema.optionalKey(ParsedSchema),
  contains: Schema.optionalKey(ParsedSchema),
  minContains: Schema.optionalKey(Schema.Finite),
  maxContains: Schema.optionalKey(Schema.Finite),
  minItems: Schema.optionalKey(Schema.Finite),
  maxItems: Schema.optionalKey(Schema.Finite),
  uniqueItems: Schema.optionalKey(Schema.Boolean),
  minLength: Schema.optionalKey(Schema.Finite),
  maxLength: Schema.optionalKey(Schema.Finite),
  pattern: Schema.optionalKey(Schema.String),
  format: Schema.optionalKey(Schema.String),
  minimum: Schema.optionalKey(Schema.Finite),
  maximum: Schema.optionalKey(Schema.Finite),
  exclusiveMinimum: Schema.optionalKey(Schema.Finite),
  exclusiveMaximum: Schema.optionalKey(Schema.Finite),
  multipleOf: Schema.optionalKey(Schema.Finite),
  readOnly: Schema.optionalKey(Schema.Boolean),
  description: Schema.optionalKey(Schema.String),
});

type Keywords = typeof Keywords.Type;

/** RFC 3339 `full-time`, which is narrower than Zod's own time check. */
const fullTime = globalThis.String
  .raw`/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/`;

/** String checks for the formats Zod 3 validates. Formats in neither table are annotations. */
const formatChecks: Readonly<Record<string, string>> = {
  email: ".email()",
  uri: ".url()",
  "uri-reference": ".url()",
  uuid: ".uuid()",
  guid: ".uuid()",
  "date-time": ".datetime({ offset: true })",
  date: ".date()",
  time: `.regex(${fullTime})`,
  duration: ".duration()",
  ipv4: `.ip({ version: "v4" })`,
  ipv6: `.ip({ version: "v6" })`,
  base64: ".base64()",
  emoji: ".emoji()",
  nanoid: ".nanoid()",
  cuid: ".cuid()",
  cuid2: ".cuid2()",
  ulid: ".ulid()",
};

/** Formats the Zod 4 output validates that Zod 3 has no check for. */
const unsupportedFormats = new Set([
  "hostname",
  "mac",
  "cidr",
  "cidr-v6",
  "base64url",
  "e164",
  "credit_card",
  "iban",
  "jwt",
  "xid",
  "ksuid",
]);

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function json(value: unknown): string {
  return Formatter.formatJson(value);
}

/** `open` and `close` around `items`, on one line when it is short. */
function group(open: string, items: readonly string[], close: string): string {
  if (items.length === 0) return `${open}${close}`;
  const inline = `${open}${Array.join(items, ", ")}${close}`;
  if (inline.length <= 80 && !pipe(inline, String.includes("\n"))) return inline;

  const lines = pipe(
    items,
    Array.map((item) => `${item},`),
    Array.join("\n"),
  );

  return `${open}\n${indent(lines, 2)}\n${close}`;
}

function call(callee: string, args: readonly string[]): string {
  return group(`${callee}(`, args, ")");
}

function list(items: readonly string[]): string {
  return group("[", items, "]");
}

/** An object literal, one property per line. `__proto__` is computed so it stays an own key. */
function shapeLiteral(entries: ReadonlyArray<readonly [string, string]>): string {
  if (entries.length === 0) return "{}";

  const lines = pipe(
    entries,
    Array.map(([key, value]) => {
      const name = key === "__proto__" ? `[${json(key)}]` : identifier.test(key) ? key : json(key);

      return `${name}: ${value},`;
    }),
    Array.join("\n"),
  );

  return `{\n${indent(lines, 2)}\n}`;
}

function union(options: readonly string[]): string {
  if (!Array.isReadonlyArrayNonEmpty(options)) return "z.never()";
  return options.length === 1 ? Array.headNonEmpty(options) : call("z.union", [list(options)]);
}

function intersection(parts: readonly string[]): string {
  return Array.isReadonlyArrayNonEmpty(parts)
    ? Array.reduce(Array.tailNonEmpty(parts), Array.headNonEmpty(parts), (left, right) =>
        call("z.intersection", [left, right]),
      )
    : "z.any()";
}

function isEmptySchema(schema: ParsedSchema): boolean {
  return schema === true || (Predicate.isObject(schema) && Record.keys(schema).length === 0);
}

const regexSource = Effect.fnUntraced(function* (
  pattern: string,
  path: string,
): Effect.fn.Return<string, ZodGenerationError> {
  yield* Effect.try({
    try: () => new RegExp(pattern),
    catch: (cause) =>
      new ZodGenerationError({ message: `${path}: Invalid pattern ${json(pattern)}`, cause }),
  });

  return `new RegExp(${json(pattern)})`;
});

const literal = Effect.fnUntraced(function* (
  value: unknown,
  path: string,
): Effect.fn.Return<string, ZodGenerationError> {
  if (value === null) return "z.null()";

  if (Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value))
    return `z.literal(${json(value)})`;

  return yield* new ZodGenerationError({
    message: `${path}: Zod 3 only supports string, number, boolean, and null enum and const values`,
  });
});

const enumExpression = Effect.fnUntraced(function* (
  values: readonly unknown[],
  path: string,
): Effect.fn.Return<string, ZodGenerationError> {
  if (values.length > 1 && Array.every(values, Predicate.isString))
    return call("z.enum", [list(Array.map(values, json))]);

  return union(yield* Effect.forEach(values, (value) => literal(value, path)));
});

const stringExpression = Effect.fnUntraced(function* (
  node: Keywords,
  path: string,
): Effect.fn.Return<string, ZodGenerationError> {
  if (node.format !== undefined && unsupportedFormats.has(node.format))
    return yield* new ZodGenerationError({
      message: `${path}: Zod 3 cannot validate format ${node.format}`,
    });

  return Array.join(
    [
      "z.string()",
      node.format === undefined ? "" : (formatChecks[node.format] ?? ""),
      node.minLength === undefined ? "" : `.min(${json(node.minLength)})`,
      node.maxLength === undefined ? "" : `.max(${json(node.maxLength)})`,
      node.pattern ? `.regex(${yield* regexSource(node.pattern, path)})` : "",
    ],
    "",
  );
});

function numberExpression(node: Keywords, integer: boolean): string {
  return Array.join(
    [
      integer ? "z.number().int()" : "z.number()",
      node.minimum === undefined ? "" : `.min(${json(node.minimum)})`,
      node.maximum === undefined ? "" : `.max(${json(node.maximum)})`,
      node.exclusiveMinimum === undefined ? "" : `.gt(${json(node.exclusiveMinimum)})`,
      node.exclusiveMaximum === undefined ? "" : `.lt(${json(node.exclusiveMaximum)})`,
      node.multipleOf === undefined ? "" : `.multipleOf(${json(node.multipleOf)})`,
    ],
    "",
  );
}

const objectExpression = Effect.fnUntraced(function* (
  node: Keywords,
  path: string,
  context: Zod3Context,
): Effect.fn.Return<string, ZodGenerationError> {
  const required = new Set(node.required ?? []);

  const shape = yield* Effect.forEach(Record.toEntries(node.properties ?? {}), ([key, property]) =>
    zod3Expression(property, `${path}/properties/${key}`, context).pipe(
      Effect.map((value) => [key, required.has(key) ? value : `${value}.optional()`] as const),
    ),
  );

  const additional =
    node.additionalProperties === undefined || isEmptySchema(node.additionalProperties)
      ? undefined
      : yield* zod3Expression(node.additionalProperties, `${path}/additionalProperties`, context);

  const object = `z.object(${shapeLiteral(shape)})`;

  const patterns = yield* Effect.forEach(
    Record.toEntries(node.patternProperties ?? {}),
    Effect.fnUntraced(function* ([pattern, schema]) {
      const patternPath = `${path}/patternProperties/${pattern}`;

      return list([
        yield* regexSource(pattern, patternPath),
        yield* zod3Expression(schema, patternPath, context),
      ]);
    }),
  );

  // JSON Schema allows unknown keys unless additionalProperties says otherwise.
  const base = Array.isReadonlyArrayNonEmpty(patterns)
    ? call("__openapiPatternProperties", [
        `${object}.passthrough()`,
        list(patterns),
        list(Array.map(shape, ([key]) => json(key))),
        additional ?? "undefined",
      ])
    : additional === undefined
      ? `${object}.passthrough()`
      : additional === "z.never()"
        ? `${object}.strict()`
        : `${object}.catchall(${additional})`;

  if (Array.isReadonlyArrayNonEmpty(patterns)) context.helpers.add("patternProperties");

  // Keys are always strings, so a propertyNames schema without a type still constrains them.
  const propertyNames =
    node.propertyNames === undefined || isEmptySchema(node.propertyNames)
      ? undefined
      : yield* zod3Expression(
          Predicate.isObject(node.propertyNames) && node.propertyNames.type === undefined
            ? { type: "string", ...node.propertyNames }
            : node.propertyNames,
          `${path}/propertyNames`,
          context,
        );

  if (
    propertyNames === undefined &&
    node.minProperties === undefined &&
    node.maxProperties === undefined
  )
    return base;

  context.helpers.add("objectGuards");

  return call("__openapiObjectGuards", [
    base,
    propertyNames ?? "undefined",
    node.minProperties === undefined ? "undefined" : json(node.minProperties),
    node.maxProperties === undefined ? "undefined" : json(node.maxProperties),
  ]);
});

const arrayExpression = Effect.fnUntraced(function* (
  node: Keywords,
  path: string,
  context: Zod3Context,
): Effect.fn.Return<string, ZodGenerationError> {
  const bounds = Array.join(
    [
      node.minItems === undefined ? "" : `.min(${json(node.minItems)})`,
      node.maxItems === undefined ? "" : `.max(${json(node.maxItems)})`,
    ],
    "",
  );

  const items =
    node.items === undefined || isEmptySchema(node.items)
      ? "z.any()"
      : yield* zod3Expression(node.items, `${path}/items`, context);

  let array = `z.array(${items})${bounds}`;

  // Positional schemas constrain the elements that are present. A Zod 3 tuple requires all of
  // them, so the positions are checked on a plain array instead.
  if (node.prefixItems !== undefined) {
    const positions = yield* Effect.forEach(node.prefixItems, (item, index) =>
      zod3Expression(item, `${path}/prefixItems/${index}`, context),
    );

    context.helpers.add("tuple");

    array = call("__openapiTuple", [
      `z.array(z.any())${bounds}`,
      list(positions),
      items === "z.never()" ? "undefined" : items,
    ]);
  }

  if (node.uniqueItems !== true && node.contains === undefined) return array;
  context.helpers.add("arrayGuards");

  return call("__openapiArrayGuards", [
    array,
    json(node.uniqueItems === true),
    node.contains === undefined
      ? "undefined"
      : yield* zod3Expression(node.contains, `${path}/contains`, context),
    json(node.minContains ?? 1),
    node.maxContains === undefined ? "undefined" : json(node.maxContains),
  ]);
});

const typedExpression = Effect.fnUntraced(function* (
  node: Keywords,
  type: string,
  path: string,
  context: Zod3Context,
): Effect.fn.Return<string, ZodGenerationError> {
  switch (type) {
    case "string":
      return yield* stringExpression(node, path);
    case "number":
      return numberExpression(node, false);
    case "integer":
      return numberExpression(node, true);
    case "boolean":
      return "z.boolean()";
    case "null":
      return "z.null()";
    case "object":
      return yield* objectExpression(node, path, context);
    case "array":
      return yield* arrayExpression(node, path, context);
    default:
      return yield* new ZodGenerationError({ message: `${path}: Unsupported type ${type}` });
  }
});

/** The schema's own keywords, without `allOf`, `anyOf`, and `oneOf`. */
const baseExpression = Effect.fnUntraced(function* (
  node: Keywords,
  path: string,
  context: Zod3Context,
): Effect.fn.Return<string, ZodGenerationError> {
  if (node.not !== undefined) {
    // Normalization leaves only `not: {}`, which accepts nothing.
    if (Predicate.isObject(node.not) && Record.keys(node.not).length === 0) return "z.never()";
    return yield* new ZodGenerationError({ message: `${path}: Unsupported not constraint` });
  }

  if (node.$ref) return context.ref(yield* definitionName(node.$ref));
  if (node.enum !== undefined) return yield* enumExpression(node.enum, path);
  if (node.const !== undefined) return yield* literal(node.const, path);
  if (node.type === undefined || node.type === "") return "z.any()";

  if (Predicate.isString(node.type)) return yield* typedExpression(node, node.type, path, context);

  return union(
    yield* Effect.forEach(node.type, (type) => typedExpression(node, type, path, context)),
  );
});

/**
 * A Zod 3 expression for a normalized schema, with the same meaning that Zod 4's
 * `z.fromJSONSchema` gives it. `path` locates the schema in error messages.
 */
export const zod3Expression = Effect.fnUntraced(function* (
  schema: ParsedSchema,
  path: string,
  context: Zod3Context,
): Effect.fn.Return<string, ZodGenerationError> {
  if (typeof schema === "boolean") return schema ? "z.any()" : "z.never()";

  const node = yield* Schema.decodeEffect(Keywords)(schema).pipe(
    Effect.mapError(
      (cause) => new ZodGenerationError({ message: `${path}: Unsupported keyword value`, cause }),
    ),
  );

  const anyOf =
    node.anyOf === undefined
      ? []
      : [
          union(
            yield* Effect.forEach(node.anyOf, (part, index) =>
              zod3Expression(part, `${path}/anyOf/${index}`, context),
            ),
          ),
        ];

  const oneOfOptions =
    node.oneOf === undefined
      ? undefined
      : yield* Effect.forEach(node.oneOf, (part, index) =>
          zod3Expression(part, `${path}/oneOf/${index}`, context),
        );

  if (oneOfOptions !== undefined && oneOfOptions.length > 1) context.helpers.add("oneOf");

  const oneOf =
    oneOfOptions === undefined
      ? []
      : [
          oneOfOptions.length > 1
            ? call("__openapiOneOf", [list(oneOfOptions)])
            : union(oneOfOptions),
        ];

  const allOf = yield* Effect.forEach(node.allOf ?? [], (part, index) =>
    zod3Expression(part, `${path}/allOf/${index}`, context),
  );

  const composed = [...anyOf, ...oneOf, ...allOf];

  const hasOwnKeywords =
    Boolean(node.type) ||
    node.enum !== undefined ||
    node.const !== undefined ||
    node.not !== undefined ||
    Boolean(node.$ref);

  const base =
    hasOwnKeywords || composed.length === 0 ? [yield* baseExpression(node, path, context)] : [];

  return Array.join(
    [
      intersection([...base, ...composed]),
      node.readOnly === true ? ".readonly()" : "",
      node.description ? `.describe(${json(node.description)})` : "",
    ],
    "",
  );
});
