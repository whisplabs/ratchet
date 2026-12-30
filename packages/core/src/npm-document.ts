const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;
const OPEN_ARRAY = 0x5b;
const CLOSE_ARRAY = 0x5d;

const join = (parts: readonly Uint8Array[]) => {
  const joined = new Uint8Array(
    parts.reduce((length, part) => length + part.length, 0)
  );
  let offset = 0;

  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }

  return new TextDecoder().decode(joined);
};

/**
 * Cuts an npm package document down to its version names and dates while it downloads.
 * Popular packages publish more than 60 MB, nearly all of it the manifest of each version,
 * which is more than a Worker can hold. Memory use here depends on the number of versions only.
 *
 * It walks the JSON by bytes, which is safe because every byte it looks for is ASCII and UTF-8
 * never reuses those inside other characters. It does not validate: a truncated or malformed
 * document yields malformed output, which the caller's schema then refuses.
 */
const makeReader = () => {
  /** Closing byte of each container we are inside. */
  const stack: number[] = [];
  const versions: string[] = [];
  let time = "null";
  let section = "";
  let inString = false;
  let escaped = false;
  let expectsKey = false;
  let recording: "key" | "time" | undefined;
  let recorded: Uint8Array[] = [];

  const push = (chunk: Uint8Array) => {
    let from = 0;

    const stop = (end: number) => {
      recorded.push(chunk.slice(from, end));
      const text = join(recorded);
      recorded = [];
      recording = undefined;

      return text;
    };

    for (let index = 0; index < chunk.length; index += 1) {
      const byte = chunk[index];

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (byte === BACKSLASH) {
          escaped = true;
        } else if (byte === QUOTE) {
          inString = false;

          if (recording === "key") {
            const key = stop(index + 1);

            if (stack.length === 1) {
              section = key;
            } else {
              versions.push(key);
            }
          }
        }

        continue;
      }

      switch (byte) {
        case QUOTE: {
          inString = true;

          if (
            expectsKey &&
            (stack.length === 1 || (stack.length === 2 && section === '"versions"'))
          ) {
            recording = "key";
            from = index;
          }

          expectsKey = false;
          break;
        }

        case OPEN_OBJECT:
        case OPEN_ARRAY: {
          if (byte === OPEN_OBJECT && stack.length === 1 && section === '"time"') {
            recording = "time";
            from = index;
          }

          stack.push(byte === OPEN_OBJECT ? CLOSE_OBJECT : CLOSE_ARRAY);
          expectsKey = byte === OPEN_OBJECT;
          break;
        }

        case CLOSE_OBJECT:
        case CLOSE_ARRAY: {
          stack.pop();
          expectsKey = false;

          if (recording === "time" && stack.length === 1) {
            time = stop(index + 1);
          }

          break;
        }

        case COMMA: {
          expectsKey = stack.at(-1) === CLOSE_OBJECT;
          break;
        }

        case COLON: {
          expectsKey = false;
          break;
        }

        default:
      }
    }

    if (recording !== undefined) {
      recorded.push(chunk.slice(from));
    }
  };

  /** The same document with an empty manifest for each version. */
  const finish = () =>
    `{"time":${time},"versions":{${versions.map((name) => `${name}:{}`).join(",")}}}`;

  return { finish, push } as const;
};

export const NpmDocument = { makeReader } as const;
