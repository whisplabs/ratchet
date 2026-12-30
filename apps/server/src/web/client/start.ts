import { Effect, Schema } from "effect";
import type { Scope } from "effect";
import type { Renderer } from "effect/ui";

import { HANDOFF_ID, handoffOf, ROOT_ID } from "../handoff.js";

/** Takes over the page the server rendered, from the same props and state. */
export const start = <Props>(
  schema: Schema.Codec<Props, unknown>,
  hydrate: (
    props: Props,
    container: Element,
    state: Renderer.State
  ) => Effect.Effect<unknown, never, Scope.Scope>
) =>
  Effect.gen(function* takeOver() {
    const container = document.querySelector(`#${ROOT_ID}`);
    const payload = document.querySelector(`#${HANDOFF_ID}`);

    if (container === null || payload === null) {
      return yield* Effect.die(
        new Error("The page is missing its root or its state.")
      );
    }

    const { props, state } = yield* Schema.decodeUnknownEffect(
      handoffOf(schema)
    )(payload.textContent ?? "");

    yield* hydrate(props, container, state);

    return yield* Effect.never;
  }).pipe(Effect.scoped);
