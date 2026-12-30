import { Context, Duration, Effect, Layer, Redacted, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientResponse } from "effect/http";

import { makeGithubTokens } from "./github-tokens.js";
import type { Purpose } from "./github-tokens.js";
import { NpmDocument } from "./npm-document.js";
import type { ProjectRef, Provider } from "./ref.js";
import { sha256 } from "./secrets.js";
import { Version } from "./version.js";

/** One release as published upstream, before Ratchet assigns it a sequence number. */
export interface UpstreamRelease {
  readonly version: string;
  readonly publishedAt: string | null;
  readonly prerelease: boolean;
  readonly url: string;
  readonly notes: string | null;
}

export class ProjectNotFound extends Schema.TaggedError<
  ProjectNotFound,
  { readonly brand: unique symbol }
>()(
  "ProjectNotFound",
  { message: Schema.String, ref: Schema.String },
  { httpApiStatus: 404 }
) {}

export class RegistryUnavailable extends Schema.TaggedError<
  RegistryUnavailable,
  { readonly brand: unique symbol }
>()(
  "RegistryUnavailable",
  { message: Schema.String, ref: Schema.String },
  { httpApiStatus: 502 }
) {}

export type RegistryError = ProjectNotFound | RegistryUnavailable;

const MAX_RELEASES = 100;
const MAX_NOTES = 20_000;
/** A Worker has 128 MB for everything it is doing, so one answer may not take much of it. */
const MAX_BODY = 16_000_000;

const NullableString = Schema.NullOr(Schema.String);
const NullableArray = <S extends Schema.Top>(item: S) =>
  Schema.NullOr(Schema.Array(item));

/** Tags that are not releases: Cosign signatures and attestations, and bare CI run numbers. */
const MACHINE_TAG = /^(?:sha256-[0-9a-f]{64}.*|\d{9,11})$/u;

const decodeDockerToken = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ token: Schema.RedactedFromValue(Schema.String) })
  )
);

interface Attempts {
  readonly count: number;
  readonly timeout: Duration.Input;
}

const ONE_ATTEMPT: Attempts = { count: 1, timeout: "20 seconds" };

interface Adapter {
  readonly url: (name: string) => string;
  readonly attempts?: Attempts;
  readonly maxReleases?: number;
  /** Shrinks the answer as it arrives, for registries whose documents are too big to hold. */
  readonly makeReader?: typeof NpmDocument.makeReader;
  readonly read: (
    name: string,
    body: string
  ) => Effect.Effect<readonly UpstreamRelease[], Schema.SchemaError>;
}

const release = (
  version: string,
  url: string,
  options: {
    readonly notes?: string | null | undefined;
    readonly prerelease?: boolean | undefined;
    readonly publishedAt?: string | null | undefined;
  } = {}
): UpstreamRelease => ({
  notes: options.notes ? options.notes.slice(0, MAX_NOTES) : null,
  prerelease: options.prerelease === true || Version.isPrerelease(version),
  publishedAt: options.publishedAt ?? null,
  url,
  version,
});

const json = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  url: Adapter["url"],
  toReleases: (name: string, body: S["Type"]) => readonly UpstreamRelease[]
): Adapter => {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(schema));

  return {
    read: (name, body) =>
      Effect.map(decode(body), (value) => toReleases(name, value)),
    url,
  };
};

const encodeSegments = (name: string) =>
  name.split("/").map(encodeURIComponent).join("/");

const forge = (origin: string) =>
  json(
    Schema.Array(
      Schema.Struct({
        body: Schema.optional(NullableString),
        draft: Schema.Boolean,
        html_url: Schema.String,
        prerelease: Schema.Boolean,
        published_at: NullableString,
        tag_name: Schema.String,
      })
    ),
    (name) => `${origin}/repos/${encodeSegments(name)}/releases`,
    (_, releases) =>
      releases
        .filter(({ draft }) => !draft)
        .map((item) =>
          release(item.tag_name, item.html_url, {
            notes: item.body,
            prerelease: item.prerelease,
            publishedAt: item.published_at,
          })
        )
  );

const withQuery = (adapter: Adapter, query: string): Adapter => ({
  ...adapter,
  url: (name) => `${adapter.url(name)}?${query}`,
});

// The module proxy escapes upper-case letters as `!` plus the lower-case letter.
const goPath = (name: string) =>
  encodeSegments(name).replaceAll(/[A-Z]/gu, (letter) => `!${letter.toLowerCase()}`);

const ADAPTERS: Record<Provider, Adapter> = {
  // Codeberg leaves random requests hanging while others answer in under a second, so give up early and ask again.
  codeberg: {
    ...withQuery(forge("https://codeberg.org/api/v1"), "limit=20"),
    attempts: { count: 8, timeout: "2 seconds" },
  },
  crates: json(
    Schema.Struct({
      versions: Schema.Array(
        Schema.Struct({
          created_at: Schema.String,
          num: Schema.String,
          yanked: Schema.Boolean,
        })
      ),
    }),
    (name) => `https://crates.io/api/v1/crates/${name}`,
    (name, { versions }) =>
      versions
        .filter(({ yanked }) => !yanked)
        .map(({ created_at, num }) =>
          release(num, `https://crates.io/crates/${name}/${num}`, {
            publishedAt: created_at,
          })
        )
  ),
  // The registry API, not hub.docker.com: Hub allows 180 requests a minute per address, which
  // hosts with shared addresses exceed. The registry allows 1,500 but has no dates.
  docker: {
    ...json(
      Schema.Struct({ tags: NullableArray(Schema.String) }),
      (name) => `https://registry-1.docker.io/v2/${encodeSegments(name)}/tags/list`,
      (name, { tags }) =>
        (tags ?? [])
          .filter((tag) => !MACHINE_TAG.test(tag))
          .map((tag) =>
            release(
              tag,
              `https://hub.docker.com/r/${name}/tags?name=${encodeURIComponent(tag)}`
            )
          )
    ),
    // One response lists every tag with no dates, so a low cap would hide new tags on older lines.
    maxReleases: 10_000,
  },
  github: withQuery(forge("https://api.github.com"), "per_page=50"),
  gitlab: json(
    Schema.Array(
      Schema.Struct({
        _links: Schema.Struct({ self: Schema.String }),
        description: Schema.optional(NullableString),
        released_at: NullableString,
        tag_name: Schema.String,
      })
    ),
    (name) =>
      `https://gitlab.com/api/v4/projects/${encodeURIComponent(name)}/releases?per_page=50`,
    (_, releases) =>
      releases.map((item) =>
        release(item.tag_name, item._links.self, {
          notes: item.description,
          publishedAt: item.released_at,
        })
      )
  ),
  go: {
    read: (name, body) =>
      Effect.succeed(
        body
          .split("\n")
          .filter((line) => line !== "")
          .map((version) =>
            release(version, `https://pkg.go.dev/${name}@${version}`)
          )
      ),
    url: (name) => `https://proxy.golang.org/${goPath(name)}/@v/list`,
  },
  hex: json(
    Schema.Struct({
      releases: Schema.Array(
        Schema.Struct({ inserted_at: Schema.String, version: Schema.String })
      ),
    }),
    (name) => `https://hex.pm/api/packages/${name}`,
    (name, { releases }) =>
      releases.map(({ inserted_at, version }) =>
        release(version, `https://hex.pm/packages/${name}/${version}`, {
          publishedAt: inserted_at,
        })
      )
  ),
  npm: {
    ...json(
      Schema.Struct({
        time: Schema.Record(Schema.String, Schema.Unknown),
        versions: Schema.Record(Schema.String, Schema.Unknown),
      }),
      (name) => `https://registry.npmjs.org/${name.replace("/", "%2F")}`,
      (name, { time, versions }) =>
        Object.keys(versions).map((version) => {
          const publishedAt = time[version];
  
          return release(
            version,
            `https://www.npmjs.com/package/${name}/v/${version}`,
            {
              publishedAt: typeof publishedAt === "string" ? publishedAt : null,
            }
          );
        })
    ),
    makeReader: NpmDocument.makeReader,
  },
  packagist: json(
    Schema.Struct({
      packages: Schema.Record(
        Schema.String,
        Schema.Array(
          Schema.Struct({
            time: Schema.optional(NullableString),
            version: Schema.String,
          })
        )
      ),
    }),
    (name) => `https://repo.packagist.org/p2/${name}.json`,
    (name, { packages }) =>
      (packages[name] ?? []).map(({ time, version }) =>
        release(version, `https://packagist.org/packages/${name}#${version}`, {
          publishedAt: time,
        })
      )
  ),
  pypi: json(
    Schema.Struct({
      releases: Schema.Record(
        Schema.String,
        Schema.Array(
          Schema.Struct({
            upload_time_iso_8601: Schema.String,
            yanked: Schema.Boolean,
          })
        )
      ),
    }),
    (name) => `https://pypi.org/pypi/${name}/json`,
    (name, { releases }) =>
      Object.entries(releases).flatMap(([version, files]) => {
        const file = files.find(({ yanked }) => !yanked);

        return file === undefined
          ? []
          : [
              release(version, `https://pypi.org/project/${name}/${version}/`, {
                publishedAt: file.upload_time_iso_8601,
              }),
            ];
      })
  ),
  rubygems: json(
    Schema.Array(
      Schema.Struct({
        created_at: Schema.String,
        number: Schema.String,
        platform: Schema.String,
        prerelease: Schema.Boolean,
      })
    ),
    (name) => `https://rubygems.org/api/v1/versions/${name}.json`,
    (name, versions) =>
      versions
        .filter(({ platform }) => platform === "ruby")
        .map((item) =>
          release(
            item.number,
            `https://rubygems.org/gems/${name}/versions/${item.number}`,
            { prerelease: item.prerelease, publishedAt: item.created_at }
          )
        )
  ),
};

/** Newest first. Dates decide when both sides have one, otherwise version order does. */
export const newestFirst = (
  left: Pick<UpstreamRelease, "publishedAt" | "version">,
  right: Pick<UpstreamRelease, "publishedAt" | "version">
) => {
  if (left.publishedAt !== null && right.publishedAt !== null) {
    const delta = Date.parse(right.publishedAt) - Date.parse(left.publishedAt);

    if (delta !== 0 && !Number.isNaN(delta)) {
      return delta;
    }
  }

  return Version.compare(right.version, left.version) ?? 0;
};

class BodyTooLarge extends Schema.TaggedError<
  BodyTooLarge,
  { readonly brand: unique symbol }
>()("BodyTooLarge", {}) {}

/** Reads an answer without ever holding more of it than a Worker can afford. */
const readBody = Effect.fnUntraced(function* readBody(
  response: HttpClientResponse.HttpClientResponse,
  makeReader: Adapter["makeReader"]
) {
  if (response.status === 304) {
    return "";
  }

  if (makeReader !== undefined && response.status === 200) {
    const reader = makeReader();

    yield* Stream.runForEach(response.stream, (chunk) =>
      Effect.sync(() => {
        reader.push(chunk);
      })
    );

    return reader.finish();
  }

  const decoder = new TextDecoder();
  let size = 0;
  let text = "";

  yield* Stream.runForEach(response.stream, (chunk) => {
    size += chunk.length;

    if (size > MAX_BODY) {
      return Effect.fail(new BodyTooLarge());
    }

    text += decoder.decode(chunk, { stream: true });

    return Effect.void;
  });

  return text + decoder.decode();
});

export type Lookup =
  | { readonly _tag: "Unchanged" }
  | {
      readonly _tag: "Found";
      readonly etag: string | null;
      /** Newest first. Up to 100, or 10,000 for Docker tags. */
      readonly releases: readonly UpstreamRelease[];
    };

export interface RegistryService {
  /** Pass the etag of the stored copy to learn cheaply that nothing changed. */
  readonly releases: (
    ref: ProjectRef,
    etag: string | null,
    purpose: Purpose
  ) => Effect.Effect<Lookup, RegistryError>;
}

export class Registry extends Context.Service<Registry, RegistryService>()(
  "@ratchet/core/Registry"
) {
  static readonly layer = Layer.effect(
    Registry,
    Effect.gen(function* makeRegistry() {
      const client = yield* HttpClient.HttpClient;
      const github = yield* makeGithubTokens;

      /** Docker's registry wants a short-lived anonymous token for each image. */
      const dockerToken = Effect.fnUntraced(function* dockerToken({ key, name }: ProjectRef) {
        const url = `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${name}:pull`;

        const { token } = yield* client.get(url).pipe(
          Effect.flatMap((response) => response.text),
          Effect.flatMap(decodeDockerToken),
          Effect.timeout("10 seconds"),
          Effect.mapError(
            () =>
              new RegistryUnavailable({
                message:
                  "docker did not issue a token. Stored releases are unaffected; try again shortly.",
                ref: key,
              })
          )
        );

        return token;
      });

      const releases = Effect.fn("Registry.releases")(function* releases(
        ref: ProjectRef,
        etag: string | null,
        purpose: Purpose
      ) {
        const adapter = ADAPTERS[ref.provider];

        const unavailable = (message: string) =>
          new RegistryUnavailable({ message, ref: ref.key });

        const base = HttpClientRequest.get(adapter.url(ref.name)).pipe(
          HttpClientRequest.setHeaders({
            "user-agent": "ratchet-release-tracker",
            ...(etag === null ? {} : { "if-none-match": etag }),
          })
        );

        const { count, timeout } = adapter.attempts ?? ONE_ATTEMPT;

        const send = (token: Redacted.Redacted<string> | null) =>
          client
            .execute(
              token === null
                ? base
                : HttpClientRequest.setHeader(
                    base,
                    "authorization",
                    `Bearer ${Redacted.value(token)}`
                  )
            )
            .pipe(
              Effect.flatMap((response) =>
                Effect.map(readBody(response, adapter.makeReader), (body) => ({
                  body,
                  headers: response.headers,
                  status: response.status,
                }))
              ),
              Effect.timeout(timeout),
              Effect.retry({ times: count - 1 }),
              Effect.mapError((error) =>
                unavailable(
                  error._tag === "BodyTooLarge"
                    ? `${ref.provider} sent more than ${MAX_BODY / 1_000_000} MB for this project, which is more than Ratchet reads. It cannot be watched here. Try its source repo instead.`
                    : `${ref.provider} did not respond. Try again shortly.`
                )
              )
            );

        const answer = yield* ref.provider === "github"
          ? github.run(ref.key, purpose, send)
          : ref.provider === "docker"
            ? Effect.flatMap(dockerToken(ref), send)
            : send(null);

        if (answer === undefined) {
          return yield* unavailable(
            github.count === 0
              ? "GitHub's anonymous limit is used up for now. Stored releases are unaffected. The operator can set GITHUB_TOKENS to raise it."
              : `All ${github.count} GitHub tokens are resting or rejected. Stored releases and scheduled checks are unaffected; try again within the hour.`
          );
        }

        const { body, headers, status } = answer;

        if (status === 304) {
          return { _tag: "Unchanged" as const };
        }

        // Docker answers 401 for an image that is private or does not exist.
        if (
          status === 404 ||
          status === 410 ||
          (status === 401 && ref.provider === "docker")
        ) {
          return yield* new ProjectNotFound({
            message: `${ref.provider} has no project named ${ref.name}. Check the spelling and the provider.`,
            ref: ref.key,
          });
        }

        if (status < 200 || status >= 300) {
          const limited = status === 403 || status === 429;

          return yield* unavailable(
            limited
              ? `${ref.provider} is rate limiting Ratchet (HTTP ${status}). Stored releases are unaffected; try again later.`
              : `${ref.provider} answered HTTP ${status}. Stored releases are unaffected; try again later.`
          );
        }

        // Docker sends no etag, so the body's hash stands in for one.
        const version =
          ref.provider === "docker" ? yield* sha256(body) : (headers.etag ?? null);

        if (version !== null && version === etag) {
          return { _tag: "Unchanged" as const };
        }

        const found = yield* adapter.read(ref.name, body).pipe(
          Effect.mapError(() =>
            unavailable(
              `${ref.provider} answered in a shape Ratchet does not understand. This needs a fix in Ratchet's ${ref.provider} adapter.`
            )
          )
        );

        return {
          _tag: "Found" as const,
          etag: version,
          releases: found
            .toSorted(newestFirst)
            .slice(0, adapter.maxReleases ?? MAX_RELEASES),
        };
      });

      return Registry.of({ releases });
    })
  );
}
