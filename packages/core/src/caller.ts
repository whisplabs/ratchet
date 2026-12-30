import { Context, Effect } from "effect";

/** Network address of the current call, or null when the host does not report one. */
export const CallerAddress = Context.Reference<string | null>(
  "@ratchet/core/CallerAddress",
  { defaultValue: () => null }
);

/**
 * Takes one GitHub lookup from the caller's allowance and says whether there was one left.
 * Only GitHub is counted, because its allowance is shared by every agent on the server.
 * Hosts open to the internet should provide a real limit. The default has none.
 */
export const GithubLookupLimit = Context.Reference<{
  readonly take: (address: string | null) => Effect.Effect<boolean>;
}>("@ratchet/core/GithubLookupLimit", {
  defaultValue: () => ({ take: () => Effect.succeed(true) }),
});
