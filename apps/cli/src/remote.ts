import { failureSchemaOf, implement } from "@ratchet/capability";
import type { AnyContract, ContractFailureOf, OutputOf } from "@ratchet/capability";
import { Config, Effect, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

export class ServerUnreachable extends Schema.TaggedError<
  ServerUnreachable,
  { readonly brand: unique symbol }
>()("ServerUnreachable", { message: Schema.String }) {}

const settings = Config.all({
  token: Config.option(Config.Redacted("RATCHET_TOKEN")),
  url: Config.String("RATCHET_URL").pipe(
    Config.withDefault("http://127.0.0.1:4747")
  ),
});

/** Implements a contract by calling a Ratchet server, so the CLI shares its schemas and nothing else. */
export const remote = <C extends AnyContract>(contract: C) => {
  const encodeInput = Schema.encodeUnknownEffect(
    Schema.fromJsonString(contract.input)
  );
  const decodeOutput = Schema.decodeUnknownEffect(
    Schema.fromJsonString(contract.output)
  );
  const decodeFailure = Schema.decodeUnknownEffect(
    Schema.fromJsonString(failureSchemaOf(contract))
  );

  const call = Effect.fnUntraced(function* call(input: unknown) {
    const { token, url } = yield* settings;
    const body = yield* encodeInput(input);

    const unreachable = (reason: string) =>
      new ServerUnreachable({
        message: `${reason} Check RATCHET_URL (now ${url}) and that the server is running.`,
      });

    const request = HttpClientRequest.post(
      new URL(`/api/${contract.name}`, url)
    ).pipe(HttpClientRequest.bodyText(body, "application/json"));

    const client = yield* HttpClient.HttpClient;

    const response = yield* client
      .execute(
        Option.isSome(token)
          ? HttpClientRequest.setHeader(
              request,
              "authorization",
              `Bearer ${Redacted.value(token.value)}`
            )
          : request
      )
      .pipe(Effect.mapError(() => unreachable("Ratchet did not answer.")));

    const text = yield* response.text.pipe(
      Effect.mapError(() => unreachable("Ratchet's answer was cut short."))
    );

    if (response.status === 200) {
      return yield* decodeOutput(text);
    }

    const failure = yield* decodeFailure(text).pipe(
      Effect.mapError(() =>
        unreachable(`Ratchet answered HTTP ${response.status}.`)
      )
    );

    return yield* Effect.fail(failure);
  });

  return implement(
    contract,
    // SAFETY: both channels were just decoded with this contract's own output and failure schemas. Everything else is a local fault, which dies with its message.
    (input) =>
      call(input).pipe(
        Effect.catchIf(
          (error) =>
            error instanceof ServerUnreachable ||
            Schema.isSchemaError(error) ||
            error instanceof Config.ConfigError,
          (error) => Effect.die(error)
        )
      ) as Effect.Effect<
        OutputOf<C>["Type"],
        ContractFailureOf<C>["Type"],
        HttpClient.HttpClient
      >
  );
};
