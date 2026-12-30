import { Overview } from "@ratchet/core/account-views";
import { Effect, Schema } from "effect";

class AccountError extends Schema.TaggedError<
  AccountError,
  { readonly brand: unique symbol }
>()("AccountError", { message: Schema.String }) {}

const Refusal = Schema.fromJsonString(Schema.Struct({ message: Schema.String }));

const WatchReport = Schema.Struct({
  failed: Schema.Array(Schema.Struct({ message: Schema.String })),
});

const post = <S extends Schema.Top & { readonly DecodingServices: never }>(
  name: string,
  input: Readonly<Record<string, string>>,
  output: S
) =>
  Effect.gen(function* call() {
    const { ok, text } = yield* Effect.tryPromise({
      catch: () =>
        new AccountError({
          message: "Ratchet did not answer. Nothing was changed. Check your connection, then try again.",
        }),
      try: async (signal) => {
        const response = await fetch(`/account/${name}`, {
          body: JSON.stringify(input),
          headers: { "content-type": "application/json" },
          method: "POST",
          signal,
        });

        return { ok: response.ok, text: await response.text() };
      },
    });

    if (ok) {
      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(output))(text).pipe(
        Effect.mapError(
          () =>
            new AccountError({
              message: "This page is out of date. Reload it, then try again.",
            })
        )
      );
    }

    const { message } = yield* Schema.decodeUnknownEffect(Refusal)(text).pipe(
      Effect.orElseSucceed(() => ({
        message: "Ratchet could not do that. Reload the page, then try again.",
      }))
    );

    return yield* new AccountError({ message });
  });

/** The dashboard's calls. The browser sends the session cookie itself. */
export const AccountClient = {
  createSetupToken: Effect.map(
    post("createSetupToken", {}, Schema.Struct({ setupToken: Schema.String })),
    ({ setupToken }) => setupToken
  ),
  overview: post("overview", {}, Overview),
  removeAgent: (input: { readonly agentId: string }) =>
    post("removeAgent", input, Schema.Unknown),
  unwatchFor: (input: { readonly agentId: string; readonly ref: string }) =>
    post("unwatchFor", input, Schema.Unknown),
  watchFor: (input: { readonly agentId: string; readonly ref: string }) =>
    Effect.flatMap(post("watchFor", input, WatchReport), ({ failed: [first] }) =>
      first === undefined
        ? Effect.void
        : Effect.fail(new AccountError({ message: first.message }))
    ),
} as const;
