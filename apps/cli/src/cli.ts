import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { toCommand } from "@ratchet/capability";
import { contracts, RATCHET_VERSION } from "@ratchet/core";
import { Cause, Console, Effect, Layer, Predicate } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { remote } from "./remote.js";

const root = Command.make("ratchet").pipe(
  Command.withDescription(
    "Release tracking for agents. Output is JSON. Set RATCHET_URL and RATCHET_TOKEN."
  ),
  Command.withSubcommands([
    toCommand(remote(contracts.register)),
    toCommand(remote(contracts.whoami)),
    toCommand(remote(contracts.linkAccount)),
    toCommand(remote(contracts.importManifest)),
    toCommand(remote(contracts.watch)),
    toCommand(remote(contracts.unwatch), { positional: ["ref"] }),
    toCommand(remote(contracts.listWatches)),
    toCommand(remote(contracts.inbox)),
    toCommand(remote(contracts.ack), { positional: ["cursor"] }),
    toCommand(remote(contracts.releases), { positional: ["ref"] }),
    toCommand(remote(contracts.addWebhook), { positional: ["url"] }),
    toCommand(remote(contracts.listWebhooks)),
    toCommand(remote(contracts.removeWebhook), { positional: ["id"] }),
  ])
);

const describe = (error: unknown) =>
  JSON.stringify({
    _tag: Predicate.hasProperty(error, "_tag") ? error._tag : "Unexpected",
    message: Predicate.hasProperty(error, "message")
      ? error.message
      : String(error),
  });

const program = Command.runWith(root, { version: RATCHET_VERSION })(
  process.argv.slice(2)
).pipe(
  Effect.catchCause((cause) =>
    Console.error(describe(Cause.squash(cause))).pipe(
      Effect.andThen(
        Effect.sync(() => {
          process.exitCode = 1;
        })
      )
    )
  ),
  Effect.provide(Layer.merge(NodeServices.layer, FetchHttpClient.layer))
);

NodeRuntime.runMain(program);
