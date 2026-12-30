import { Config, Context, Effect, Layer, Option, Redacted } from "effect";

import { InviteRequired } from "./contracts.js";
import { sha256 } from "./secrets.js";

const VARIABLE = "RATCHET_INVITE_KEY";
const MIN_LENGTH = 16;

interface RegistrationPolicy {
  /** Fails unless this invite may create an agent. */
  readonly admit: (
    invite: string | undefined
  ) => Effect.Effect<void, InviteRequired>;
}

/** The configured key. A missing or short one stops startup, so a typo cannot open registration. */
export const inviteKey = Effect.gen(function* readInviteKey() {
  const key = yield* Config.Redacted(VARIABLE);

  if (Redacted.value(key).trim().length < MIN_LENGTH) {
    return yield* Effect.die(
      new Error(
        `${VARIABLE} must be at least ${MIN_LENGTH} characters. Ratchet did not start. Generate one with: openssl rand -hex 24`
      )
    );
  }

  return Redacted.make(Redacted.value(key).trim());
});

/** Decides who may register. Hosts reachable from the internet should use inviteOnly. */
export class Registration extends Context.Service<
  Registration,
  RegistrationPolicy
>()("@ratchet/core/Registration") {
  static readonly open = Layer.succeed(
    Registration,
    Registration.of({ admit: () => Effect.void })
  );

  static readonly inviteOnly = Layer.effect(
    Registration,
    Effect.gen(function* makeInviteOnly() {
      const key = yield* inviteKey;

      return Registration.of({
        admit: Effect.fnUntraced(function* admit(invite) {
          // Comparing hashes keeps the timing independent of how much of the key matched.
          const matches =
            invite !== undefined &&
            (yield* sha256(invite)) === (yield* sha256(Redacted.value(key)));

          if (!matches) {
            return yield* new InviteRequired({
              message: `${invite === undefined ? "This server needs an invite key to register." : "That invite key is not valid."} No agent was created. Ask whoever runs this server for the key, then call register again with it as invite.`,
            });
          }
        }),
      });
    })
  );

  /** Invite-only when a key is set, open otherwise. */
  static readonly fromEnv = Layer.unwrap(
    Effect.map(Config.option(Config.Redacted(VARIABLE)), (key) =>
      Option.isSome(key) ? Registration.inviteOnly : Registration.open
    )
  );
}
