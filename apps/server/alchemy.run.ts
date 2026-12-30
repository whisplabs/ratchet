import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { localState } from "alchemy/State/LocalState";
import { Effect, Layer } from "effect";

import RatchetWorker from "./src/worker.js";

// Cloudflare.state() deploys a state-store Worker on first use, so local dev must not touch it.
const state = Layer.unwrap(
  Effect.map(Alchemy.ALCHEMY_DEV, (dev) =>
    dev ? localState() : Cloudflare.state()
  ).pipe(Effect.orDie)
);

export default Alchemy.Stack(
  "Ratchet",
  { providers: Cloudflare.providers(), state },
  Effect.gen(function* stack() {
    const worker = yield* RatchetWorker;

    return { url: worker.url };
  })
);
