import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Ref, Result } from "effect";
import { TestClock } from "effect/testing";
import { HttpClient, HttpClientResponse } from "effect/http";

import { capabilities, CurrentToken, Registry, Store, Tracker } from "../src/index.js";
import { ProjectNotFound } from "../src/registry.js";
import type { UpstreamRelease } from "../src/registry.js";
import { hmacSha256 } from "../src/secrets.js";
import { sqliteLayer } from "../src/sqlite.js";

const [register, , , , watch, unwatch, listWatches, inbox, ack, releases, addWebhook, listWebhooks] =
  capabilities;

const release = (version: string, day: number): UpstreamRelease => ({
  notes: `Notes for ${version}`,
  prerelease: version.includes("-"),
  publishedAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
  url: `https://example.com/${version}`,
  version,
});

const harness = Effect.gen(function* harness() {
  const upstream = yield* Ref.make<readonly UpstreamRelease[]>([
    release("1.0.0", 1),
  ]);
  const status = yield* Ref.make(200);
  const posts = yield* Ref.make<
    readonly { readonly body: string; readonly signature: string | undefined }[]
  >([]);

  const client = HttpClient.make((request) =>
    Effect.gen(function* respond() {
      const body =
        request.body._tag === "Uint8Array"
          ? new TextDecoder().decode(request.body.body)
          : "";

      yield* Ref.update(posts, (all) => [
        ...all,
        { body, signature: request.headers["x-ratchet-signature"] },
      ]);

      return HttpClientResponse.fromWeb(
        request,
        new Response(null, { status: yield* Ref.get(status) })
      );
    })
  );

  const registry = Registry.of({
    releases: (ref) =>
      ref.name === "missing"
        ? Effect.fail(new ProjectNotFound({ message: "gone", ref: ref.key }))
        : Effect.map(Ref.get(upstream), (all) => ({
            _tag: "Found" as const,
            etag: null,
            releases: all.toReversed(),
          })),
  });

  const layer = Tracker.layer.pipe(
    Layer.provideMerge(Store.layer),
    Layer.provideMerge(sqliteLayer(":memory:")),
    Layer.provideMerge(Layer.succeed(Registry, registry)),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client))
  );

  return { context: yield* Layer.build(layer), posts, status, upstream };
});

const publish = (
  upstream: Ref.Ref<readonly UpstreamRelease[]>,
  ...added: readonly UpstreamRelease[]
) =>
  Effect.gen(function* publishAndSweep() {
    yield* Ref.update(upstream, (all) => [...all, ...added]);
    yield* TestClock.adjust("20 minutes");
    const tracker = yield* Tracker;
    yield* tracker.sweep();
  });

describe("an agent's life", () => {
  it.effect("delivers only new matching releases and resumes from the last ack", () =>
    Effect.gen(function* test() {
      const { context, upstream } = yield* harness;

      yield* Effect.gen(function* flow() {
        const { token } = yield* register.handler({ name: "bot" });

        yield* Effect.gen(function* asAgent() {
          const report = yield* watch.handler({
            projects: [
              { current: "1.0.0", ref: "npm:widget" },
              { ref: "npm:missing" },
              { ref: "gibberish" },
            ],
          });

          expect(report.watching).toEqual(["npm:widget"]);
          expect(report.failed.map(({ error }) => error)).toEqual([
            "ProjectNotFound",
            "InvalidRef",
          ]);
          expect((yield* inbox.handler({})).items).toEqual([]);

          yield* publish(
            upstream,
            release("1.1.0", 2),
            release("2.0.0-beta.1", 3),
            release("2.0.0", 4)
          );

          const first = yield* inbox.handler({ limit: 1 });
          expect(first.items.map(({ bump, version }) => [version, bump])).toEqual([
            ["1.1.0", "minor"],
          ]);
          expect(first.hasMore).toBe(true);

          yield* ack.handler({ cursor: first.cursor });
          const second = yield* inbox.handler({});
          expect(second.items.map(({ bump, version }) => [version, bump])).toEqual([
            ["2.0.0", "major"],
          ]);

          const { watches } = yield* listWatches.handler({});
          expect(watches[0]).toMatchObject({ behind: "major", latest: "2.0.0" });

          const plan = yield* releases.handler({ ref: "npm:widget", since: "1.0.0" });
          expect(plan.releases.map(({ version }) => version)).toEqual([
            "2.0.0",
            "1.1.0",
          ]);

          yield* unwatch.handler({ ref: "npm:widget" });
          expect((yield* inbox.handler({})).items).toEqual([]);
        }).pipe(Effect.provideService(CurrentToken, token));
      }).pipe(Effect.provideContext(context));
    })
  );

  it.effect("keeps agents apart and refuses missing or unknown tokens", () =>
    Effect.gen(function* test() {
      const { context, upstream } = yield* harness;

      yield* Effect.gen(function* flow() {
        const one = yield* register.handler({ name: "one" });
        const two = yield* register.handler({ name: "two" });

        yield* watch
          .handler({ projects: [{ ref: "npm:widget" }] })
          .pipe(Effect.provideService(CurrentToken, one.token));
        yield* publish(upstream, release("1.1.0", 2));

        const other = yield* inbox
          .handler({})
          .pipe(Effect.provideService(CurrentToken, two.token));
        expect(other.items).toEqual([]);

        for (const token of [null, "rkt_wrong"]) {
          const refused = yield* Effect.result(
            inbox.handler({}).pipe(Effect.provideService(CurrentToken, token))
          );
          expect(Result.isFailure(refused) && refused.failure._tag).toBe(
            "Unauthenticated"
          );
        }
      }).pipe(Effect.provideContext(context));
    })
  );

  it.effect("refuses an ack that would hide future releases", () =>
    Effect.gen(function* test() {
      const { context } = yield* harness;

      yield* Effect.gen(function* flow() {
        const { token } = yield* register.handler({ name: "bot" });
        const refused = yield* Effect.result(
          ack
            .handler({ cursor: 999 })
            .pipe(Effect.provideService(CurrentToken, token))
        );
        expect(Result.isFailure(refused) && refused.failure._tag).toBe("Refused");
      }).pipe(Effect.provideContext(context));
    })
  );

  it.effect("signs webhooks and retries a failed delivery", () =>
    Effect.gen(function* test() {
      const { context, posts, status, upstream } = yield* harness;

      yield* Effect.gen(function* flow() {
        const { token } = yield* register.handler({ name: "bot" });

        yield* Effect.gen(function* asAgent() {
          yield* watch.handler({ projects: [{ ref: "npm:widget" }] });

          for (const url of [
            "http://example.com/x",
            "https://127.0.0.1/x",
            "https://[::1]/x",
            "https://localhost/x",
            "https://db.internal/x",
          ]) {
            expect(
              Result.isFailure(yield* Effect.result(addWebhook.handler({ url })))
            ).toBe(true);
          }

          const { secret } = yield* addWebhook.handler({
            url: "https://example.com/hook",
          });

          yield* Ref.set(status, 500);
          yield* publish(upstream, release("1.1.0", 2));
          expect((yield* listWebhooks.handler({})).webhooks[0]).toMatchObject({
            failures: 1,
          });

          yield* Ref.set(status, 204);
          const tracker = yield* Tracker;
          yield* tracker.sweep();
          yield* tracker.sweep();

          const sent = yield* Ref.get(posts);
          expect(sent).toHaveLength(2);
          expect(sent[1]?.body).toBe(sent[0]?.body);
          expect(sent[1]?.signature).toBe(
            `sha256=${yield* hmacSha256(secret, sent[1]?.body ?? "")}`
          );
          expect((yield* listWebhooks.handler({})).webhooks[0]).toMatchObject({
            failures: 0,
            lastError: null,
          });
        }).pipe(Effect.provideService(CurrentToken, token));
      }).pipe(Effect.provideContext(context));
    })
  );

  it.effect("does not mistake a number inside a tag name for the latest version", () =>
    Effect.gen(function* test() {
      const { context, upstream } = yield* harness;
      yield* Ref.set(upstream, [
        release("12.3.1", 1),
        release("dev-preview-react19", 2),
      ]);

      yield* Effect.gen(function* flow() {
        const { token } = yield* register.handler({ name: "bot" });

        yield* Effect.gen(function* asAgent() {
          yield* watch.handler({ projects: [{ ref: "npm:widget" }] });
          const { watches } = yield* listWatches.handler({});

          expect(watches[0]?.latest).toBe("12.3.1");
        }).pipe(Effect.provideService(CurrentToken, token));
      }).pipe(Effect.provideContext(context));
    })
  );
});
