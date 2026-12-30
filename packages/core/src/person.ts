import { Context, Effect } from "effect";

import { Unauthenticated } from "./contracts.js";
import { sha256 } from "./secrets.js";
import { Store } from "./store.js";

/** The raw session token of the current browser request. Only the website sets it. */
export const CurrentSession = Context.Reference<string | null>(
  "@ratchet/core/CurrentSession",
  { defaultValue: () => null }
);

/** Where this server is reached from outside, for links that a person opens. */
export const PublicOrigin = Context.Reference<string>(
  "@ratchet/core/PublicOrigin",
  { defaultValue: () => "http://127.0.0.1:4747" }
);

export const currentPerson = Effect.gen(function* currentPerson() {
  const token = yield* CurrentSession;
  const store = yield* Store;

  const person =
    token === null
      ? undefined
      : yield* store.personBySession(yield* sha256(token));

  return (
    person ??
    (yield* new Unauthenticated({
      message: "You are signed out. Sign in with GitHub, then try again.",
    }))
  );
});
