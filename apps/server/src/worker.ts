import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  inspectMcpRequest,
  LEGACY_SESSION_HEADER,
  legacySessionFetch,
  legacySessionOf,
  MODERN_MCP_VERSION,
  routeLegacyMcp,
} from "@ratchet/capability/legacy-mcp";
import type { StoredSession } from "@ratchet/capability/legacy-mcp";
import {
  GithubLookupLimit,
  refreshFeatured,
  Registry,
  Sql,
  StorageUnavailable,
  Store,
  Tracker,
} from "@ratchet/core";
import * as AlchemyHttp from "alchemy/Http";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Config, Effect, Layer, Option } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  FetchHttpClient,
  HttpEffect,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { requestScopedMcp, routes, sessionMcp } from "./app.js";
import { githubCredentials, GithubApp } from "./auth.js";

const SESSION_KEY = "session";

const tooMany = HttpServerResponse.jsonUnsafe(
  {
    _tag: "RateLimited",
    message:
      "Too many requests from this address. Nothing was changed. Wait 60 seconds, then retry.",
  },
  { headers: { "retry-after": "60" }, status: 429 }
);

const unavailable = (cause: unknown) =>
  new StorageUnavailable({
    message: `D1 refused the operation: ${String(cause)}`,
  });

const d1Layer = Layer.effect(
  Sql,
  Effect.gen(function* openD1() {
    const database = yield* Cloudflare.D1.Database("RatchetDatabase", {
      migrations: "../../packages/core/migrations",
    });

    const client = yield* Cloudflare.D1.QueryDatabase(database);

    return Sql.of({
      batch: (statements) =>
        statements.length === 0
          ? Effect.void
          : client
              .batch(
                statements.map(({ params, sql }) =>
                  client.prepare(sql).bind(...params)
                )
              )
              .pipe(
                Effect.provide(RuntimeContext.phantom),
                Effect.catchDefect((cause) => Effect.fail(unavailable(cause))),
                Effect.asVoid
              ),
      query: ({ params, sql }) =>
        client
          .prepare(sql)
          .bind(...params)
          .all()
          .pipe(
            Effect.provide(RuntimeContext.phantom),
            Effect.catchDefect((cause) => Effect.fail(unavailable(cause))),
            Effect.map(({ results }) => results)
          ),
    });
  })
).pipe(Layer.provide(Cloudflare.D1.QueryDatabaseBinding));

// One address cannot use up the GitHub allowance that every agent here shares.
const lookupLimitLayer = Layer.effect(
  GithubLookupLimit,
  Effect.gen(function* makeLookupLimit() {
    const limiter = yield* Cloudflare.RateLimit("GITHUB_LOOKUPS_PER_IP", {
      namespaceId: 4748,
      simple: { limit: 30, period: 60 },
    });

    return {
      take: (address: string | null) =>
        limiter.limit({ key: address ?? "unknown" }).pipe(
          Effect.provide(RuntimeContext.phantom),
          Effect.map(({ success }) => success),
          Effect.orDie
        ),
    };
  })
).pipe(Layer.provide(Cloudflare.Workers.RateLimitBinding));

const services = Layer.merge(Tracker.layer, GithubApp.layer).pipe(
  Layer.provide(lookupLimitLayer),
  Layer.provideMerge(Layer.merge(Store.layer, Registry.layer)),
  Layer.provide(d1Layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.orDie
);

/** Holds one older-protocol MCP session, since Worker isolates do not share memory. */
class McpSession extends Cloudflare.DurableObject<McpSession>()(
  "McpSession",
  Effect.gen(function* makeMcpSession() {
    const state = yield* Cloudflare.DurableObjectState;

    const serve = yield* HttpRouter.toHttpEffect(
      sessionMcp.pipe(Layer.provide(services), Layer.orDie)
    );

    const handler = HttpEffect.toWebHandler(serve);

    return legacySessionFetch({
      forward: (request) => Effect.promise(() => handler(request)),
      storage: {
        load: state.storage.get<StoredSession>(SESSION_KEY),
        save: (stored) => state.storage.put(SESSION_KEY, stored),
      },
    });
  })
) {}

export default class RatchetWorker extends Cloudflare.Worker<RatchetWorker>()(
  "Ratchet",
  Effect.gen(function* ratchetProps() {
    const githubTokens = yield* Config.option(Config.Redacted("GITHUB_TOKENS"));
    const githubApp = yield* Config.option(githubCredentials);
    const domain = yield* Config.option(Config.String("RATCHET_DOMAIN"));

    return {
      compatibility: { date: "2026-07-28" },
      dev: { port: 4748 },
      ...(Option.isSome(domain) ? { domain: domain.value } : {}),
      assets: { directory: "./dist/client" },
      env: {
        ...(Option.isSome(githubTokens)
          ? { GITHUB_TOKENS: githubTokens.value }
          : {}),
        ...(Option.isSome(githubApp)
          ? {
              GITHUB_CLIENT_ID: githubApp.value.id,
              GITHUB_CLIENT_SECRET: githubApp.value.secret,
            }
          : {}),
      },
      // Sweeps parse hundreds of registry answers. The default is 30 seconds of CPU.
      limits: { cpuMs: 300_000 },
      main: import.meta.url,
    };
  }).pipe(Effect.orDie),
  Effect.gen(function* makeRatchet() {
    const sessions = yield* McpSession;

    const perAddress = yield* Cloudflare.RateLimit("REQUESTS_PER_IP", {
      namespaceId: 4747,
      simple: { limit: 120, period: 60 },
    });
    const tracker = yield* Tracker;

    yield* Cloudflare.Workers.cron("*/5 * * * *", () =>
      Effect.andThen(tracker.sweep(), refreshFeatured())
    );

    const app = yield* HttpRouter.toHttpEffect(
      Layer.merge(routes, requestScopedMcp).pipe(
        Layer.provide(AlchemyHttp.Platform),
        Layer.orDie
      )
    );

    const forward = (session: string, request: Request) => {
      const headers = new Headers(request.headers);
      headers.set(LEGACY_SESSION_HEADER, session);

      return sessions
        .getByName(session)
        .fetch(HttpServerRequest.fromWeb(new Request(request, { headers })))
        .pipe(
          Effect.map((response) => HttpServerResponse.toWeb(response)),
          Effect.orDie
        );
    };

    return {
      fetch: Effect.gen(function* respond() {
        const request = yield* HttpServerRequest.HttpServerRequest;

        // Fails closed: a broken limiter answers 500 instead of letting traffic through.
        const { success } = yield* perAddress
          .limit({ key: request.headers["cf-connecting-ip"] ?? "unknown" })
          .pipe(Effect.provide(RuntimeContext.phantom), Effect.orDie);

        if (!success) {
          return tooMany;
        }

        const isMcp =
          new URL(request.url, "http://localhost").pathname === "/mcp";
        const modernMcp =
          request.headers["mcp-protocol-version"] === MODERN_MCP_VERSION;

        const envelope =
          isMcp && !modernMcp && request.method === "POST"
            ? yield* inspectMcpRequest(request)
            : null;

        const routing = { envelope, isMcp, modernMcp };
        const session = yield* legacySessionOf(request, routing);

        return session === null
          ? yield* app
          : yield* routeLegacyMcp({ forward }, request, session, routing);
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        services,
        Cloudflare.Workers.CronEventSourceLive,
        Cloudflare.Workers.RateLimitBinding
      )
    )
  )
) {}
