import { describe, expect, it } from "@effect/vitest";
import { capabilities, Registration, Registry, Store, Tracker } from "@ratchet/core";
import { sqliteLayer } from "@ratchet/core/sqlite";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import * as AlchemyHttp from "alchemy/Http";

import { longLivedMcp, routes } from "../src/app.js";

const registry = Layer.succeed(
  Registry,
  Registry.of({ releases: () =>
      Effect.succeed({ _tag: "Found" as const, etag: null, releases: [] }),
  })
);

const appWith = (env: Record<string, string>) => Layer.merge(routes, longLivedMcp).pipe(
  Layer.provide(Registration.fromEnv),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
  Layer.provide(Tracker.layer),
  Layer.provide(Layer.merge(Store.layer, registry)),
  Layer.provide(sqliteLayer(":memory:")),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(AlchemyHttp.Platform)
);

const clientFor = (env: Record<string, string>) => Effect.map(
  Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(appWith(env), { disableLogger: true })),
    ({ dispose }) => Effect.promise(dispose)
  ),
  ({ handler }) => ({
    get: (path: string) =>
      Effect.promise(() => handler(new Request(`http://localhost${path}`))),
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

const client = clientFor({});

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

  it.effect("registers only agents with the invite key when one is set", () =>
    Effect.gen(function* test() {
      const invite = "a-long-enough-invite-key";
      const http = yield* clientFor({ RATCHET_INVITE_KEY: invite });
      const attempt = (body: object) =>
        http.post("/api/register", { name: "t", ...body });

      for (const body of [{}, { invite: "" }, { invite: `${invite}x` }]) {
        const refused = yield* attempt(body);

        expect(refused.status).toBe(403);
        expect(yield* json(refused)).toMatchObject({ _tag: "InviteRequired" });
      }

      const admitted = yield* attempt({ invite });

      expect(admitted.status).toBe(200);
      expect(tokenIn(yield* text(admitted))).not.toBe("");
    })
  );

  it.effect("refuses to start with an empty or short invite key", () =>
    Effect.gen(function* test() {
      for (const key of ["", "   ", "short"]) {
        const exit = yield* Layer.build(Registration.fromEnv).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown(
                { RATCHET_INVITE_KEY: key },
                { preserveEmptyStrings: true }
              )
            )
          ),
          Effect.exit
        );

        expect(exit._tag).toBe("Failure");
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
