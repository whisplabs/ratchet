import { Effect } from "effect";

/**
 * Copies text that may still be on its way. The write starts at once with a promise for the text,
 * because Safari only allows it during the click itself.
 */
export const copyText = <E>(text: Effect.Effect<string, E>) =>
  Effect.tryPromise(() =>
    navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": Effect.runPromise(text).then(
          (value) => new Blob([value], { type: "text/plain" })
        ),
      }),
    ])
  );
