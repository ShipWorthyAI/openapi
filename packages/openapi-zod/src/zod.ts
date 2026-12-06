import * as NodeModule from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Array, Effect, Option, Predicate, Schema, String, pipe } from "effect";
import { ZodGenerationError } from "./errors.ts";

/** The Zod major version the generated module imports. */
export type ZodVersion = 3 | 4;

// The generated code targets the zod range in this package's peerDependencies: one
// alternative per supported major, such as `^3.23.8 || 4.6.7`.
const GeneratorPackageJson = Schema.Struct({
  peerDependencies: Schema.Struct({ zod: Schema.String }),
});

/** The peer range alternative for `version`: an exact version, or a caret range. */
const requiredZodRange = Effect.fnUntraced(function* (
  version: ZodVersion,
): Effect.fn.Return<string, ZodGenerationError> {
  const manifest = yield* Effect.try({
    try: () => NodeModule.createRequire(import.meta.url)("../package.json") as unknown,
    catch: (cause) =>
      new ZodGenerationError({ message: "#: Cannot read the zod generator package.json", cause }),
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(GeneratorPackageJson)),
    Effect.mapError(
      (cause) =>
        new ZodGenerationError({ message: "#: Cannot read the required zod version", cause }),
    ),
  );

  const range = pipe(
    manifest.peerDependencies.zod,
    String.split("||"),
    Array.map(String.trim),
    Array.findFirst((alternative) => versionParts(floorOf(alternative))?.[0] === version),
  );

  if (Option.isNone(range))
    return yield* new ZodGenerationError({
      message: `#: Cannot read the required zod ${version} version`,
    });

  return range.value;
});

/** The lowest version a peer range alternative accepts: `^3.23.8` and `3.23.8` give `3.23.8`. */
function floorOf(range: string): string {
  return pipe(range, String.startsWith("^")) ? pipe(range, String.slice(1)) : range;
}

/** `[major, minor, patch]` of a version, ignoring any prerelease tag. */
function versionParts(value: string): readonly [number, number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whether `version` satisfies `range`: an exact version, or a caret range on one major. */
function satisfies(version: string, range: string): boolean {
  if (!pipe(range, String.startsWith("^"))) return version === range;
  const found = versionParts(version);
  const floor = versionParts(floorOf(range));
  if (!found || !floor || found[0] !== floor[0]) return false;
  return found[1] > floor[1] || (found[1] === floor[1] && found[2] >= floor[2]);
}

const PackageJson = Schema.Struct({
  version: Schema.String,
  exports: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});

function isMissingPackage(cause: unknown): boolean {
  return (
    Predicate.isObject(cause) &&
    (cause.code === "ERR_MODULE_NOT_FOUND" || cause.code === "MODULE_NOT_FOUND")
  );
}

const findZodPackage = Effect.fnUntraced(function* (
  from: string,
): Effect.fn.Return<string | undefined, ZodGenerationError> {
  // Only an installed package can be imported by the generated module. Bun's
  // resolver may otherwise auto-install a version from its global cache.
  const resolver = yield* Effect.try({
    try: () => NodeModule.createRequire(from),
    catch: (cause) =>
      new ZodGenerationError({ message: `#: Cannot resolve zod from ${from}`, cause }),
  });

  const start = yield* Effect.try({
    try: () => new URL(".", from),
    catch: (cause) =>
      new ZodGenerationError({ message: `#: Cannot resolve zod from ${from}`, cause }),
  });

  const candidates = Array.unfold(Option.some(start), (directory) =>
    Option.map(directory, (url) => {
      const parent = new URL("..", url);

      return [
        new URL("node_modules/zod/package.json", url),
        parent.href === url.href ? Option.none() : Option.some(parent),
      ] as const;
    }),
  );

  const found = yield* Effect.forEach(candidates, (candidate) =>
    Effect.try({
      try: () => resolver.resolve(fileURLToPath(candidate)),
      catch: (cause) =>
        new ZodGenerationError({ message: `#: Cannot resolve zod from ${from}`, cause }),
    }).pipe(
      Effect.catchIf(
        (error) => isMissingPackage(error.cause),
        () => Effect.void,
      ),
    ),
  );

  return Option.getOrUndefined(Array.findFirst(found, Predicate.isString));
});

interface InstalledZod {
  readonly manifestPath: string;
  readonly manifest: typeof PackageJson.Type;
  /** Whether the package was found from the output file rather than the generator. */
  readonly fromOutput: boolean;
}

/** The zod package installed for `from`, an ESM file URL, with its decoded manifest. */
const installedZod = Effect.fnUntraced(function* (
  from: string,
  fromOutput: boolean,
): Effect.fn.Return<InstalledZod | undefined, ZodGenerationError> {
  const manifestPath = yield* findZodPackage(from);
  if (!manifestPath) return undefined;

  const rawManifest = yield* Effect.try({
    try: () => NodeModule.createRequire(manifestPath)(manifestPath) as unknown,
    catch: (cause) =>
      new ZodGenerationError({ message: `#: Cannot read zod package at ${manifestPath}`, cause }),
  });

  const manifest = yield* Schema.decodeUnknownEffect(PackageJson)(rawManifest).pipe(
    Effect.mapError(
      (cause) =>
        new ZodGenerationError({ message: `#: Cannot read zod version at ${manifestPath}`, cause }),
    ),
  );

  return { manifestPath, manifest, fromOutput };
});

const outputUrlOf = Effect.fnUntraced(function* (
  outputPath: string,
): Effect.fn.Return<string, ZodGenerationError> {
  return yield* Effect.try({
    try: () => pathToFileURL(outputPath).href,
    catch: (cause) =>
      new ZodGenerationError({ message: `#: Cannot resolve zod from ${outputPath}`, cause }),
  });
});

/**
 * Check the Zod 3 installation visible to the generated file, when there is one. Zod 3 output is
 * plain schema expressions, so generation itself does not need to load the package.
 */
export const checkZod3 = Effect.fnUntraced(function* (
  outputPath?: string,
): Effect.fn.Return<void, ZodGenerationError> {
  if (outputPath === undefined) return;
  const installed = yield* installedZod(yield* outputUrlOf(outputPath), true);
  if (!installed) return;
  const range = yield* requiredZodRange(3);

  if (!satisfies(installed.manifest.version, range))
    return yield* new ZodGenerationError({
      message: `#: Found zod@${installed.manifest.version} at ${installed.manifestPath} (resolved from ${outputPath}); zodVersion 3 requires zod@${range}`,
    });
});

/** Resolve the package visible to an ESM output file, then load its import entry. */
export const loadZod = Effect.fnUntraced(function* (
  outputPath?: string,
): Effect.fn.Return<typeof import("zod"), ZodGenerationError> {
  const outputPackage = outputPath
    ? yield* installedZod(yield* outputUrlOf(outputPath), true)
    : undefined;

  const installed = outputPackage ?? (yield* installedZod(import.meta.url, false));
  if (!installed)
    return yield* new ZodGenerationError({
      message: `#: Cannot resolve zod from ${outputPath ?? import.meta.url} or the generator`,
    });

  const { manifest, manifestPath } = installed;
  const requiredVersion = yield* requiredZodRange(4);

  if (!satisfies(manifest.version, requiredVersion)) {
    const zod3 = satisfies(manifest.version, yield* requiredZodRange(3))
      ? ". Set zodVersion to 3 (--zod-version 3) to generate Zod 3 validators"
      : "";

    return yield* new ZodGenerationError({
      message: `#: Found zod@${manifest.version} at ${manifestPath} (resolved from ${installed.fromOutput ? outputPath : import.meta.url}); require zod@${requiredVersion}${zod3}`,
    });
  }

  const rootExport = manifest.exports?.["."];
  const importEntry = Predicate.isObject(rootExport) ? rootExport.import : undefined;
  if (!Predicate.isString(importEntry) || !pipe(importEntry, String.startsWith("./")))
    return yield* new ZodGenerationError({
      message: `#: Cannot resolve zod import entry at ${manifestPath}`,
    });

  const entry = yield* Effect.try({
    try: () => fileURLToPath(new URL(importEntry, pathToFileURL(manifestPath))),
    catch: (cause) =>
      new ZodGenerationError({
        message: `#: Cannot resolve zod import entry at ${manifestPath}`,
        cause,
      }),
  });

  const loaded = yield* Effect.try({
    try: () => NodeModule.createRequire(manifestPath)(entry) as unknown,
    catch: (cause) =>
      new ZodGenerationError({ message: `#: Cannot import zod at ${entry}`, cause }),
  });

  if (
    !Predicate.isObject(loaded) ||
    !Predicate.isFunction(loaded.fromJSONSchema) ||
    !Predicate.isFunction(loaded.compile)
  )
    return yield* new ZodGenerationError({
      message: `#: zod@${manifest.version} at ${entry} does not expose fromJSONSchema and compile`,
    });

  return loaded as typeof import("zod");
});
