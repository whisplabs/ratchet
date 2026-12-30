import { Context, Effect } from "effect";

import { Unauthenticated } from "./contracts.js";
import { sha256 } from "./secrets.js";
import { Store } from "./store.js";

/** The raw bearer token of the current call. Each surface sets it; handlers resolve it. */
export const CurrentToken = Context.Reference<string | null>(
  "@ratchet/core/CurrentToken",
  { defaultValue: () => null }
);

export const bearerToken = (header: string | undefined) =>
  /^Bearer\s+(?<token>\S+)$/iu.exec(header ?? "")?.groups?.token ?? null;

export const currentAgent = Effect.gen(function* currentAgent() {
  const token = yield* CurrentToken;

  if (token === null) {
    return yield* new Unauthenticated({
      message:
        "This call needs a token. Call register once, then send it as Authorization: Bearer <token>.",
    });
  }

  const store = yield* Store;
  const agent = yield* store.agentByTokenHash(yield* sha256(token));

  return (
    agent ??
    (yield* new Unauthenticated({
      message:
        "That token is not recognised. Check it was copied whole, or call register for a new identity.",
    }))
  );
});
