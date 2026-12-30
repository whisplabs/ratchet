import { Effect } from "effect";

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const encode = (text: string) => new TextEncoder().encode(text);

export const randomSecret = (prefix: string) =>
  Effect.sync(
    () => `${prefix}_${hex(crypto.getRandomValues(new Uint8Array(24)))}`
  );

/** Consonants only, from RFC 8628: easy to read aloud and unable to spell words. */
const CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

/** Eight letters for a person to compare. Rejects high bytes so every letter is equally likely. */
export const randomCode = Effect.sync(() => {
  let code = "";

  while (code.length < 8) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < 240 && code.length < 8) {
        code += CODE_LETTERS.charAt(byte % CODE_LETTERS.length);
      }
    }
  }

  return code;
});

export const sha256 = (text: string) =>
  Effect.promise(async () =>
    hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(text))))
  );

export const hmacSha256 = (secret: string, text: string) =>
  Effect.promise(async () => {
    const key = await crypto.subtle.importKey(
      "raw",
      encode(secret),
      { hash: "SHA-256", name: "HMAC" },
      false,
      ["sign"]
    );

    return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, encode(text))));
  });
