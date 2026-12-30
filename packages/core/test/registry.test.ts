import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Result } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { ProjectRef } from "../src/ref.js";
import { Registry } from "../src/registry.js";

const respond = (body: string, status = 200) =>
  Registry.layer.pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(body, { status }))
          )
        )
      )
    )
  );

const releases = (key: string) =>
  Effect.gen(function* load() {
    const ref = yield* Effect.fromResult(ProjectRef.parse(key));
    const registry = yield* Registry;

    const found = yield* registry.releases(ref, null, "sweep");

    return found._tag === "Found" ? found.releases : [];
  });

const NPM = JSON.stringify({
  time: {
    "1.0.0": "2026-01-01T00:00:00.000Z",
    "1.1.0": "2026-02-01T00:00:00.000Z",
    "2.0.0-beta.1": "2026-03-01T00:00:00.000Z",
    created: "2026-01-01T00:00:00.000Z",
    "9.9.9": "2026-01-15T00:00:00.000Z",
  },
  versions: { "1.0.0": {}, "1.1.0": {}, "2.0.0-beta.1": {} },
});

describe("Registry", () => {
  it.effect("reads npm newest first and drops unpublished versions", () =>
    Effect.gen(function* test() {
      const found = yield* releases("npm:widget");

      expect(found.map(({ prerelease, version }) => [version, prerelease])).toEqual([
        ["2.0.0-beta.1", true],
        ["1.1.0", false],
        ["1.0.0", false],
      ]);
    }).pipe(Effect.provide(respond(NPM)))
  );

  it.effect("orders go versions, which carry no dates", () =>
    Effect.gen(function* test() {
      const found = yield* releases("go:example.com/widget");

      expect(found.map(({ version }) => version)).toEqual([
        "v1.10.0",
        "v1.9.0",
        "v1.2.0",
      ]);
    }).pipe(Effect.provide(respond("v1.9.0\nv1.2.0\nv1.10.0\n")))
  );

  it.effect("skips drafts and keeps notes on GitHub", () =>
    Effect.gen(function* test() {
      const item = {
        body: "Fixes a leak.",
        draft: false,
        html_url: "https://github.com/a/b/releases/tag/v1.0.0",
        prerelease: false,
        published_at: "2026-01-01T00:00:00Z",
        tag_name: "v1.0.0",
      };

      const found = yield* releases("github:a/b").pipe(
        Effect.provide(
          respond(JSON.stringify([{ ...item, draft: true, tag_name: "v2" }, item]))
        )
      );

      expect(found).toHaveLength(1);
      expect(found[0]?.notes).toBe("Fixes a leak.");
    })
  );

  it.effect.each([
    [404, "{}", "ProjectNotFound"],
    [429, "{}", "RegistryUnavailable"],
    [200, "not json", "RegistryUnavailable"],
  ] as const)("maps HTTP %s to a typed failure", ([status, body, tag]) =>
    Effect.gen(function* test() {
      const result = yield* Effect.result(
        releases("npm:widget").pipe(Effect.provide(respond(body, status)))
      );

      expect(Result.isFailure(result) && result.failure._tag).toBe(tag);
    })
  );

  it.effect("asks GitHub conditionally and reports an unchanged project", () =>
    Effect.gen(function* test() {
      const ref = yield* Effect.fromResult(ProjectRef.parse("github:a/b"));
      const registry = yield* Registry;

      expect(yield* registry.releases(ref, '"v1"', "sweep")).toEqual({ _tag: "Unchanged" });
    }).pipe(
      Effect.provide(
        Registry.layer.pipe(
          Layer.provide(
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.succeed(
                  HttpClientResponse.fromWeb(
                    request,
                    new Response(null, {
                      status:
                        request.headers["if-none-match"] === '"v1"' ? 304 : 500,
                    })
                  )
                )
              )
            )
          )
        )
      )
    )
  );
});
