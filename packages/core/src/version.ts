import { Schema } from "effect";

export const Bump = Schema.Literals([
  "major",
  "minor",
  "patch",
  "prerelease",
  "none",
  "unknown",
]);
export type Bump = typeof Bump.Type;

export interface ParsedVersion {
  readonly numbers: readonly number[];
  readonly prerelease: readonly string[];
}

// Accepts semver, tag prefixes (`v1.2.3`, `bun-v1.5.0`, `pkg@1.0.0`), and PEP 440 (`2.0rc1`).
const VERSION =
  /^(?:.*?[^\d.])??(?<numbers>\d+(?:\.\d+)*)(?:[-_.]?(?<pre>(?:alpha|beta|canary|next|nightly|preview|pre|rc|dev|snapshot|a|b|m)(?:[-_.]?[\da-z]+)*))?(?<rest>[-+].*)?$/iu;

const SEMVER =
  /^[^\d]*?(?<numbers>\d+\.\d+\.\d+)(?:-(?<pre>[\da-z.-]+))?(?:\+.*)?$/iu;

// `tilt-80e3567756fa1008` names a commit. Its leading digits are not version 80.
const COMMIT = /(?:^|[-_])(?=\d*[a-f])[\da-f]{7,64}(?:$|[-_])/iu;
const DOTTED = /\d\.\d/u;

const parse = (text: string): ParsedVersion | undefined => {
  if (COMMIT.test(text) && !DOTTED.test(text)) {
    return undefined;
  }

  const groups = (SEMVER.exec(text) ?? VERSION.exec(text))?.groups;

  if (groups?.numbers === undefined) {
    return undefined;
  }

  return {
    numbers: groups.numbers.split(".").map(Number),
    prerelease:
      groups.pre === undefined
        ? []
        : (groups.pre.toLowerCase().match(/\d+|[a-z]+/gu) ?? []),
  };
};

const compareIdentifiers = (left: string, right: string) => {
  const leftNumeric = /^\d+$/u.test(left);
  const rightNumeric = /^\d+$/u.test(right);

  if (leftNumeric && rightNumeric) {
    return Math.sign(Number(left) - Number(right));
  }

  if (leftNumeric !== rightNumeric) {
    return leftNumeric ? -1 : 1;
  }

  return left === right ? 0 : left < right ? -1 : 1;
};

const compareParsed = (left: ParsedVersion, right: ParsedVersion): number => {
  const width = Math.max(left.numbers.length, right.numbers.length);

  for (let index = 0; index < width; index += 1) {
    const delta = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);

    if (delta !== 0) {
      return Math.sign(delta);
    }
  }

  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    return Math.sign(right.prerelease.length - left.prerelease.length);
  }

  for (const [index, identifier] of left.prerelease.entries()) {
    const other = right.prerelease[index];

    if (other === undefined) {
      return 1;
    }

    const order = compareIdentifiers(identifier, other);

    if (order !== 0) {
      return order;
    }
  }

  return left.prerelease.length === right.prerelease.length ? 0 : -1;
};

/** Undefined when either side has no recognisable version number. */
const compare = (left: string, right: string): number | undefined => {
  const a = parse(left);
  const b = parse(right);

  return a === undefined || b === undefined ? undefined : compareParsed(a, b);
};

const isPrerelease = (text: string) => (parse(text)?.prerelease.length ?? 0) > 0;

/** How large the step from one version to a newer one is. Below 1.0 a minor step counts as major. */
const bump = (from: string, to: string): Bump => {
  const a = parse(from);
  const b = parse(to);

  if (a === undefined || b === undefined) {
    return "unknown";
  }

  if (compareParsed(a, b) >= 0) {
    return "none";
  }

  const part = (version: ParsedVersion, index: number) =>
    version.numbers[index] ?? 0;

  if (part(a, 0) !== part(b, 0)) {
    return "major";
  }

  if (part(a, 1) !== part(b, 1)) {
    return part(a, 0) === 0 ? "major" : "minor";
  }

  return a.numbers.join(".") === b.numbers.join(".") ? "prerelease" : "patch";
};

export const Version = { bump, compare, isPrerelease, parse } as const;
