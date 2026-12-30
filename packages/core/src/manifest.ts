import { Result, Schema } from "effect";

import type { Provider } from "./ref.js";

export interface Dependency {
  readonly ref: string;
  readonly current: string | null;
}

const StringMap = Schema.Record(Schema.String, Schema.String);

const PackageJson = Schema.fromJsonString(
  Schema.Struct({
    dependencies: Schema.optional(StringMap),
    devDependencies: Schema.optional(StringMap),
    optionalDependencies: Schema.optional(StringMap),
  })
);

const ComposerJson = Schema.fromJsonString(
  Schema.Struct({
    require: Schema.optional(StringMap),
    "require-dev": Schema.optional(StringMap),
  })
);

const versionIn = (range: string) =>
  /\d+(?:\.\d+)*(?:-[\da-z.-]+)?/iu.exec(range)?.[0] ?? null;

const dependency = (
  provider: Provider,
  name: string,
  range: string
): Dependency => ({ current: versionIn(range), ref: `${provider}:${name}` });

const packageJson = (content: string) =>
  Result.map(Schema.decodeUnknownResult(PackageJson)(content), (file) =>
    Object.entries({
      ...file.optionalDependencies,
      ...file.devDependencies,
      ...file.dependencies,
    }).flatMap(([name, range]) => {
      const alias = /^npm:(?<target>.+)@(?<range>[^@]+)$/u.exec(range)?.groups;

      if (alias?.target !== undefined && alias.range !== undefined) {
        return [dependency("npm", alias.target, alias.range)];
      }

      // workspace:, file:, link:, git and URL specifiers do not name a registry release.
      return /[:/]/u.test(range) ? [] : [dependency("npm", name, range)];
    })
  );

const composerJson = (content: string) =>
  Result.map(Schema.decodeUnknownResult(ComposerJson)(content), (file) =>
    Object.entries({ ...file["require-dev"], ...file.require })
      .filter(([name]) => name.includes("/"))
      .map(([name, range]) => dependency("packagist", name, range))
  );

const byLine =
  (read: (line: string) => Dependency | undefined) => (content: string) =>
    Result.succeed(
      content
        .split(/\r?\n/u)
        .map(read)
        .filter((found) => found !== undefined)
    );

const requirements = byLine((line) => {
  const match =
    /^\s*(?<name>[A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*(?<range>(?:[=<>~!]=?|===)[^;#]*)?(?:[;#].*)?$/u.exec(
      line
    )?.groups;

  return match?.name === undefined
    ? undefined
    : dependency("pypi", match.name, match.range ?? "");
});

const goMod = byLine((line) => {
  const match =
    /^\s*(?:require\s+)?(?<name>[\w-]+(?:\.[\w-]+)+(?:\/[\w.~-]+)*)\s+(?<version>v\d\S*)/u.exec(
      line
    )?.groups;

  return match?.name === undefined || match.version === undefined
    ? undefined
    : { current: match.version, ref: `go:${match.name}` };
});

const gemfileLock = byLine((line) => {
  // Four spaces is a resolved gem. Deeper lines are its constraints.
  const match = /^ {4}(?<name>[\w.-]+) \((?<version>[^)]+)\)$/u.exec(line)?.groups;

  return match?.name === undefined || match.version === undefined
    ? undefined
    : dependency("rubygems", match.name, match.version);
});

const cargoToml = (content: string) => {
  const found: Dependency[] = [];
  let inDependencies = false;

  for (const line of content.split(/\r?\n/u)) {
    const section = /^\s*\[(?<name>[^\]]+)\]/u.exec(line)?.groups?.name;

    if (section !== undefined) {
      inDependencies = /(?:^|\.)(?:dev-|build-)?dependencies$/u.test(section);
      continue;
    }

    const entry = inDependencies
      ? /^\s*(?<name>[\w-]+)\s*=\s*(?<value>.+)$/u.exec(line)?.groups
      : undefined;

    if (entry?.name === undefined || entry.value === undefined) {
      continue;
    }

    const version =
      /^"(?<plain>[^"]+)"/u.exec(entry.value)?.groups?.plain ??
      /\bversion\s*=\s*"(?<table>[^"]+)"/u.exec(entry.value)?.groups?.table;

    const renamed = /\bpackage\s*=\s*"(?<name>[^"]+)"/u.exec(entry.value)
      ?.groups?.name;

    if (version !== undefined) {
      found.push(dependency("crates", renamed ?? entry.name, version));
    }
  }

  return Result.succeed(found);
};

const PARSERS = {
  "Cargo.toml": cargoToml,
  "Gemfile.lock": gemfileLock,
  "composer.json": composerJson,
  "go.mod": goMod,
  "package.json": packageJson,
  "requirements.txt": requirements,
} as const;

const isKnown = Schema.is(
  Schema.Literals([
    "Cargo.toml",
    "Gemfile.lock",
    "composer.json",
    "go.mod",
    "package.json",
    "requirements.txt",
  ])
);

const parse = (
  filename: string,
  content: string
): Result.Result<readonly Dependency[], string> => {
  const base = filename.split(/[\\/]/u).at(-1) ?? filename;

  if (!isKnown(base)) {
    return Result.fail(
      `Ratchet cannot read ${base}. Supported files: ${Object.keys(PARSERS).join(", ")}.`
    );
  }

  return Result.mapError(
    PARSERS[base](content),
    () => `${base} is not valid. Send the file's full, unmodified text.`
  );
};

export const Manifest = { parse } as const;
