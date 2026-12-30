import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { refreshFeatured, Registry, Store, Tracker } from "@ratchet/core";
import { sqliteLayer } from "@ratchet/core/sqlite";
import { Config, Effect, Layer, Schedule } from "effect";
import * as HttpStaticServer from "effect/http/HttpStaticServer";
import { FetchHttpClient, HttpRouter } from "effect/http";

import { longLivedMcp, routes } from "./app.js";
import { GithubApp } from "./auth.js";

const settings = Config.all({
  database: Config.String("RATCHET_DB").pipe(
    Config.withDefault(".data/ratchet.sqlite")
  ),
  host: Config.String("HOST").pipe(Config.withDefault("127.0.0.1")),
  port: Config.Port("PORT").pipe(Config.withDefault(4747)),
});

const sweeps = Layer.effectDiscard(
  Effect.gen(function* startSweeps() {
    const tracker = yield* Tracker;

    yield* tracker.sweep().pipe(
      Effect.andThen(refreshFeatured()),
      Effect.catch((error) => Effect.logError("Sweep failed", error)),
      Effect.repeat(Schedule.spaced("5 minutes")),
      Effect.forkScoped
    );
  })
);

// `pnpm build:web` writes these. On Cloudflare the platform serves them instead.
const website = HttpStaticServer.layer({
  root: path.resolve(import.meta.dirname, "../dist/client"),
});

const server = Layer.unwrap(
  Effect.map(settings, ({ database, host, port }) => {
    mkdirSync(path.dirname(path.resolve(database)), { recursive: true });

    return Layer.merge(
      HttpRouter.serve(Layer.mergeAll(routes, longLivedMcp, website)),
      sweeps
    ).pipe(
      Layer.provide(GithubApp.layer),
      Layer.provide(Tracker.layer),
      Layer.provide(Layer.merge(Store.layer, Registry.layer)),
      Layer.provide(sqliteLayer(database)),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(NodeHttpServer.layer(() => createServer(), { host, port }))
    );
  })
);

NodeRuntime.runMain(Layer.launch(server));
