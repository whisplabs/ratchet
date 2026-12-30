import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { localState } from "alchemy/State/LocalState";
import { Effect } from "effect";

import RatchetWorker from "./src/worker.js";

// Deploy state lives in .alchemy next to this file, so deploy from the same checkout each time.
export default Alchemy.Stack(
  "Ratchet",
  { providers: Cloudflare.providers(), state: localState() },
  Effect.gen(function* stack() {
    const worker = yield* RatchetWorker;

    return { url: worker.url };
  })
);
