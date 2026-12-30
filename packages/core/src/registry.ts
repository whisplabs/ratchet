import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { makeGithubTokens } from "./github-tokens.js";
import type { Purpose } from "./github-tokens.js";
import type { ProjectRef, Provider } from "./ref.js";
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

const NullableString = Schema.NullOr(Schema.String);

interface Adapter {
  readonly url: (name: string) => string;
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
  codeberg: withQuery(forge("https://codeberg.org/api/v1"), "limit=50"),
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
  docker: json(
    Schema.Struct({
      results: Schema.Array(
        Schema.Struct({ last_updated: NullableString, name: Schema.String })
      ),
    }),
    (name) =>
      `https://hub.docker.com/v2/repositories/${encodeSegments(name)}/tags?page_size=100&ordering=last_updated`,
    (name, { results }) =>
      results.map((tag) =>
        release(
          tag.name,
          `https://hub.docker.com/r/${name}/tags?name=${encodeURIComponent(tag.name)}`,
          { publishedAt: tag.last_updated }
        )
      )
  ),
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
  npm: json(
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

export type Lookup =
  | { readonly _tag: "Unchanged" }
  | {
      readonly _tag: "Found";
      readonly etag: string | null;
      /** Up to 100, newest first. */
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
                Effect.map(response.text, (body) => ({
                  body,
                  headers: response.headers,
                  status: response.status,
                }))
              ),
              Effect.timeout("20 seconds"),
              Effect.mapError(() =>
                unavailable(`${ref.provider} did not respond. Try again shortly.`)
              )
            );

        const answer = yield* ref.provider === "github"
          ? github.run(ref.key, purpose, send)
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

        if (status === 404 || status === 410) {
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

        const found = yield* adapter.read(ref.name, body).pipe(
          Effect.mapError(() =>
            unavailable(
              `${ref.provider} answered in a shape Ratchet does not understand. This needs a fix in Ratchet's ${ref.provider} adapter.`
            )
          )
        );

        return {
          _tag: "Found" as const,
          etag: headers.etag ?? null,
          releases: found.toSorted(newestFirst).slice(0, MAX_RELEASES),
        };
      });

      return Registry.of({ releases });
    })
  );
}
