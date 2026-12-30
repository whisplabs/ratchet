import { Result, Schema } from "effect";

export const PROVIDERS = [
  "github",
  "gitlab",
  "codeberg",
  "npm",
  "pypi",
  "crates",
  "rubygems",
  "packagist",
  "hex",
  "go",
  "docker",
] as const;

export const Provider = Schema.Literals(PROVIDERS);
export type Provider = typeof Provider.Type;

/** A tracked project. `key` is the canonical `provider:name` an agent passes around. */
export interface ProjectRef {
  readonly provider: Provider;
  readonly name: string;
  readonly key: string;
}

export class InvalidRef extends Schema.TaggedError<
  InvalidRef,
  { readonly brand: unique symbol }
>()(
  "InvalidRef",
  { ref: Schema.String, message: Schema.String },
  { httpApiStatus: 400 }
) {}

const OWNER_REPO = /^[\w.-]+\/[\w.-]+$/u;

const NAME_PATTERN: Record<Provider, RegExp> = {
  codeberg: OWNER_REPO,
  crates: /^[A-Za-z][\w-]*$/u,
  docker: OWNER_REPO,
  github: OWNER_REPO,
  gitlab: /^[\w.-]+(?:\/[\w.-]+)+$/u,
  go: /^[\w.-]+\.[a-z]+(?:\/[\w.~-]+)*$/iu,
  hex: /^[a-z][a-z0-9_]*$/u,
  npm: /^(?:@[\w.~-]+\/)?[\w.~-]+$/u,
  packagist: OWNER_REPO,
  pypi: /^[A-Za-z0-9](?:[\w.-]*[A-Za-z0-9])?$/u,
  rubygems: /^[\w.-]+$/u,
};

const CASE_INSENSITIVE: ReadonlySet<Provider> = new Set([
  "github",
  "gitlab",
  "codeberg",
  "packagist",
  "docker",
]);

const canonicalName = (provider: Provider, name: string) => {
  if (provider === "pypi") {
    return name.toLowerCase().replaceAll(/[-_.]+/gu, "-");
  }

  if (provider === "docker" && !name.includes("/")) {
    return `library/${name.toLowerCase()}`;
  }

  return CASE_INSENSITIVE.has(provider) ? name.toLowerCase() : name;
};

const URL_RULES: readonly {
  readonly host: RegExp;
  readonly path: RegExp;
  readonly provider: Provider;
}[] = [
  { host: /^github\.com$/u, path: /^\/([^/]+\/[^/]+)/u, provider: "github" },
  { host: /^gitlab\.com$/u, path: /^\/(.+?)(?:\/-\/.*)?$/u, provider: "gitlab" },
  { host: /^codeberg\.org$/u, path: /^\/([^/]+\/[^/]+)/u, provider: "codeberg" },
  {
    host: /^(?:www\.)?npmjs\.com$/u,
    path: /^\/package\/((?:@[^/]+\/)?[^/]+)/u,
    provider: "npm",
  },
  { host: /^pypi\.org$/u, path: /^\/project\/([^/]+)/u, provider: "pypi" },
  { host: /^crates\.io$/u, path: /^\/crates\/([^/]+)/u, provider: "crates" },
  { host: /^rubygems\.org$/u, path: /^\/gems\/([^/]+)/u, provider: "rubygems" },
  {
    host: /^packagist\.org$/u,
    path: /^\/packages\/([^/]+\/[^/]+)/u,
    provider: "packagist",
  },
  { host: /^hex\.pm$/u, path: /^\/packages\/([^/]+)/u, provider: "hex" },
  { host: /^pkg\.go\.dev$/u, path: /^\/([^@]+)/u, provider: "go" },
  { host: /^hub\.docker\.com$/u, path: /^\/r\/([^/]+\/[^/]+)/u, provider: "docker" },
  { host: /^hub\.docker\.com$/u, path: /^\/_\/([^/]+)/u, provider: "docker" },
];

const isProvider = Schema.is(Provider);

const refuse = (ref: string, message: string) =>
  Result.fail(new InvalidRef({ message, ref }));

const make = (input: string, provider: Provider, rawName: string) => {
  const name = canonicalName(provider, rawName);
  const traverses = name.split("/").some((part) => /^\.+$/u.test(part));

  return NAME_PATTERN[provider].test(name) && !traverses
    ? Result.succeed<ProjectRef>({ key: `${provider}:${name}`, name, provider })
    : refuse(input, `"${rawName}" is not a valid ${provider} project name.`);
};

const parseUrl = (input: string) => {
  if (!URL.canParse(input)) {
    return refuse(input, "That URL could not be parsed.");
  }

  const url = new URL(input);

  for (const { host, path, provider } of URL_RULES) {
    const name = host.test(url.hostname)
      ? path.exec(decodeURIComponent(url.pathname))?.[1]
      : undefined;

    if (name !== undefined) {
      return make(input, provider, name.replace(/(?:\.git)?\/?$/u, ""));
    }
  }

  return refuse(
    input,
    `No provider matches ${url.hostname}. Use provider:name with one of: ${PROVIDERS.join(", ")}.`
  );
};

const parse = (raw: string): Result.Result<ProjectRef, InvalidRef> => {
  const input = raw.trim();

  if (/^https?:\/\//u.test(input)) {
    return Result.try({
      catch: () =>
        new InvalidRef({ message: "That URL has invalid escapes.", ref: input }),
      try: () => parseUrl(input),
    }).pipe(Result.flatMap((parsed) => parsed));
  }

  const colon = input.indexOf(":");
  const provider = input.slice(0, Math.max(colon, 0));

  return isProvider(provider)
    ? make(input, provider, input.slice(colon + 1))
    : refuse(
        input,
        `Expected provider:name (for example npm:effect) or a project URL. Providers: ${PROVIDERS.join(", ")}.`
      );
};

export const ProjectRef = { parse } as const;
