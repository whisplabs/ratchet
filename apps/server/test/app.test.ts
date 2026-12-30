import { describe, expect, it } from "@effect/vitest";
import { capabilities, GithubLookupLimit, Registry, Store, Tracker } from "@ratchet/core";
import { sqliteLayer } from "@ratchet/core/sqlite";
import { Effect, Layer, Option } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import * as AlchemyHttp from "alchemy/Http";

import { longLivedMcp, routes } from "../src/app.js";
import { GithubApp } from "../src/auth.js";

const registry = Layer.succeed(
  Registry,
  Registry.of({ releases: () =>
      Effect.succeed({ _tag: "Found" as const, etag: null, releases: [] }),
  })
);

const oneLookupEach = Layer.sync(GithubLookupLimit, () => {
  const seen = new Set<string | null>();

  return {
    take: (address: string | null) =>
      Effect.sync(() => !seen.has(address) && seen.add(address) !== undefined),
  };
});

const github = Layer.succeed(
  GithubApp,
  Option.some({
    clientId: "app",
    profile: ({ code }: { readonly code: string }) =>
      Effect.succeed({ avatar_url: null, id: code.length, login: code }),
  })
);

const app = Layer.merge(routes, longLivedMcp).pipe(
  Layer.provide(github),
  Layer.provide(Tracker.layer),
  Layer.provide(oneLookupEach),
  Layer.provide(Layer.merge(Store.layer, registry)),
  Layer.provide(sqliteLayer(":memory:")),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(AlchemyHttp.Platform)
);

const client = Effect.map(
  Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(app, { disableLogger: true })),
    ({ dispose }) => Effect.promise(dispose)
  ),
  ({ handler }) => ({
    get: (path: string, headers: Record<string, string> = {}) =>
      Effect.promise(() =>
        handler(new Request(`http://localhost${path}`, { headers }))
      ),
    form: (
      path: string,
      fields: Record<string, string>,
      headers: Record<string, string>
    ) =>
      Effect.promise(() =>
        handler(
          new Request(`http://localhost${path}`, {
            body: new URLSearchParams(fields),
            headers,
            method: "POST",
          })
        )
      ),
    post: (path: string, body: unknown, headers: Record<string, string> = {}) =>
      Effect.promise(() =>
        handler(
          new Request(`http://localhost${path}`, {
            body: JSON.stringify(body),
            headers: { "content-type": "application/json", ...headers },
            method: "POST",
          })
        )
      ),
  })
);

const text = (response: Response) => Effect.promise(() => response.text());
const json = (response: Response) =>
  Effect.promise((): Promise<unknown> => response.json());

const tokenIn = (body: string) => /rkt_[0-9a-f]{48}/u.exec(body)?.[0] ?? "";

describe("the app", () => {
  it.effect("serves a guide that names every capability", () =>
    Effect.gen(function* test() {
      const http = yield* client;
      const response = yield* http.get("/llms.txt");
      const guide = yield* text(response);

      expect(response.headers.get("content-type")).toContain("text/markdown");

      for (const { contract } of capabilities) {
        expect(guide).toContain(`### ${contract.name}\n`);
      }
    })
  );

  it.effect("carries the bearer token over HTTP and MCP", () =>
    Effect.gen(function* test() {
      const http = yield* client;
      const token = tokenIn(
        yield* text(yield* http.post("/api/register", { name: "t" }))
      );
      const authorization = `Bearer ${token}`;

      expect((yield* http.post("/api/inbox", {})).status).toBe(401);
      expect(
        (yield* http.post("/api/inbox", {}, { authorization })).status
      ).toBe(200);

      const call = (headers: Record<string, string>) =>
        Effect.flatMap(
          http.post(
            "/mcp",
            {
              id: 1,
              jsonrpc: "2.0",
              method: "tools/call",
              params: {
                _meta: {
                  "io.modelcontextprotocol/clientCapabilities": {},
                  "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" },
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                },
                arguments: {},
                name: "inbox",
              },
            },
            {
              accept: "application/json, text/event-stream",
              "mcp-method": "tools/call",
              "mcp-name": "inbox",
              "mcp-protocol-version": "2026-07-28",
              ...headers,
            }
          ),
          json
        );

      expect(yield* call({})).toMatchObject({ result: { isError: true } });
      expect(yield* call({ authorization })).toMatchObject({
        result: { isError: false, structuredContent: { items: [] } },
      });
    })
  );

  it.effect("limits GitHub lookups per address, not other registries or other callers", () =>
    Effect.gen(function* test() {
      const http = yield* client;
      const token = tokenIn(
        yield* text(yield* http.post("/api/register", { name: "t" }))
      );
      const watch = (address: string, refs: readonly string[]) =>
        Effect.flatMap(
          http.post(
            "/api/watch",
            { projects: refs.map((ref) => ({ ref })) },
            { authorization: `Bearer ${token}`, "cf-connecting-ip": address }
          ),
          json
        );

      expect(yield* watch("192.0.2.1", ["github:a/a"])).toMatchObject({
        failed: [],
      });
      expect(
        yield* watch("192.0.2.1", ["github:b/b", "github:a/a", "npm:c"])
      ).toMatchObject({
        failed: [{ error: "RegistryUnavailable", ref: "github:b/b" }],
        watching: ["github:a/a", "npm:c"],
      });
      expect(yield* watch("192.0.2.2", ["github:b/b"])).toMatchObject({
        failed: [],
      });
    })
  );

  it.effect("shows people a page and agents the guide at the same address", () =>
    Effect.gen(function* test() {
      const http = yield* client;
      const typeFor = (accept: string) =>
        Effect.map(http.get("/", { accept }), ({ headers }) =>
          headers.get("content-type")
        );

      expect(yield* typeFor("text/html,application/xhtml+xml,*/*;q=0.8")).toContain("text/html");
      expect(yield* typeFor("text/markdown, text/html, */*")).toContain("text/markdown");
      expect(yield* typeFor("*/*")).toContain("text/markdown");

      const html = yield* text(yield* http.get("/", { accept: "text/html" }));

      expect(html).toContain('type="text/markdown" href="http://localhost/index.md"');
      expect(html).toContain("If you are an agent");
    })
  );

  /** Follows the sign-in redirects as a browser would and returns the session cookie. */
  const signIn = Effect.fnUntraced(function* signIn(
    http: Effect.Success<typeof client>,
    login: string,
    next = "/dashboard"
  ) {
    const begin = yield* http.get(`/auth/github?next=${encodeURIComponent(next)}`);
    const pending = begin.headers.get("set-cookie")?.split(";")[0] ?? "";
    const target = new URL(begin.headers.get("location") ?? "");
    const state = target.searchParams.get("state") ?? "";

    const done = yield* http.get(
      `/auth/github/callback?code=${login}&state=${state}`,
      { cookie: pending }
    );

    return {
      cookie: /ratchet_session=[^;]+/u.exec(done.headers.get("set-cookie") ?? "")?.[0] ?? "",
      location: done.headers.get("location"),
      target,
    };
  });

  it.effect("signs a person in, approves an agent and signs out", () =>
    Effect.gen(function* test() {
      const http = yield* client;
      const agent = yield* text(yield* http.post("/api/register", { name: "<b>bot" }));
      const authorization = `Bearer ${tokenIn(agent)}`;
      const link = yield* text(yield* http.post("/api/linkAccount", {}, { authorization }));
      const code = /[A-Z]{4}-[A-Z]{4}/u.exec(link)?.[0] ?? "";
      const { cookie, location, target } = yield* signIn(http, "ada", `/connect?code=${code}`);

      expect(target.searchParams.get("code_challenge_method")).toBe("S256");
      expect(target.searchParams.has("scope")).toBe(false);
      expect(location).toBe(`http://localhost/connect?code=${code}`);

      const asked = yield* text(yield* http.get(`/connect?code=${code}`, { cookie }));

      expect(asked).toContain("Add &lt;b&gt;bot to your account?");

      const approve = (origin: string) =>
        Effect.map(
          http.form("/connect", { code }, { cookie, origin }),
          ({ status }) => status
        );

      expect(yield* approve("https://evil.example")).toBe(403);
      expect(yield* approve("http://localhost")).toBe(303);
      expect(yield* json(yield* http.post("/api/whoami", {}, { authorization }))).toMatchObject({ linkedTo: "ada" });

      const overview = (headers: Record<string, string>) =>
        Effect.map(http.post("/account/overview", {}, { cookie, ...headers }), ({ status }) => status);

      expect(yield* overview({ origin: "http://localhost" })).toBe(200);
      expect(yield* overview({ origin: "https://evil.example" })).toBe(401);
      expect(yield* overview({})).toBe(401);

      yield* http.form("/auth/sign-out", {}, { cookie, origin: "http://localhost" });
      expect(yield* overview({ origin: "http://localhost" })).toBe(401);
    })
  );

  it.effect("refuses a sign-in it did not start and never redirects off the site", () =>
    Effect.gen(function* test() {
      const http = yield* client;
      const forged = yield* http.get("/auth/github/callback?code=ada&state=x", {
        cookie: "ratchet_sign_in=y|z|/dashboard",
      });

      expect(forged.headers.get("location")).toBe("http://localhost/sign-in-failed");
      expect(forged.headers.get("set-cookie")).toBeNull();

      for (const next of ["https://evil.example", "//evil.example", "/\\evil.example"]) {
        expect((yield* signIn(http, "ada", next)).location).toBe("http://localhost/dashboard");
      }
    })
  );

  it.effect("explains malformed input", () =>
    Effect.gen(function* test() {
      const http = yield* client;
      const response = yield* http.post("/api/watch", { projects: "x" });

      expect(response.status).toBe(400);
      expect(yield* json(response)).toMatchObject({
        _tag: "InvalidInput",
        message: expect.stringContaining("projects"),
      });
    })
  );
});
