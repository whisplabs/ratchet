import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Registration, Registry, Store, Tracker } from "@ratchet/core";
import { sqliteLayer } from "@ratchet/core/sqlite";
import { Config, ConfigProvider, Effect, Layer, Schedule } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";

import { longLivedMcp, routes } from "./app.js";

const settings = Config.all({
  database: Config.String("RATCHET_DB").pipe(
    Config.withDefault(".data/ratchet.sqlite")
  ),
  host: Config.String("HOST").pipe(Config.withDefault("127.0.0.1")),
  port: Config.Port("PORT").pipe(Config.withDefault(4747)),
});

// Effect reads an empty variable as unset, which here would silently open registration.
const registration = Registration.fromEnv.pipe(
  Layer.provide(
    ConfigProvider.layer(ConfigProvider.fromEnv({ preserveEmptyStrings: true }))
  )
);

const sweeps = Layer.effectDiscard(
  Effect.gen(function* startSweeps() {
    const tracker = yield* Tracker;

    yield* tracker.sweep().pipe(
      Effect.tap((result) => Effect.logInfo("Sweep finished", result)),
      Effect.catch((error) => Effect.logError("Sweep failed", error)),
      Effect.repeat(Schedule.spaced("5 minutes")),
      Effect.forkScoped
    );
  })
);

const server = Layer.unwrap(
  Effect.map(settings, ({ database, host, port }) => {
    mkdirSync(path.dirname(path.resolve(database)), { recursive: true });

    return Layer.merge(
      HttpRouter.serve(Layer.merge(routes, longLivedMcp)),
      sweeps
    ).pipe(
      Layer.provide(registration),
      Layer.provide(Tracker.layer),
      Layer.provide(Layer.merge(Store.layer, Registry.layer)),
      Layer.provide(sqliteLayer(database)),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(NodeHttpServer.layer(() => createServer(), { host, port }))
    );
  })
);

NodeRuntime.runMain(Layer.launch(server));
