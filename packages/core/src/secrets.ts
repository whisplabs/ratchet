import { Effect } from "effect";

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const encode = (text: string) => new TextEncoder().encode(text);

export const randomSecret = (prefix: string) =>
  Effect.sync(
    () => `${prefix}_${hex(crypto.getRandomValues(new Uint8Array(24)))}`
  );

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
