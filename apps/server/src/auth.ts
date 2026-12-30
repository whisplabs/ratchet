import { randomSecret, sha256, Store } from "@ratchet/core";
import { Clock, Config, Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { originOf } from "./origin.js";

const SESSION_DAYS = 30;
const SESSION_COOKIE = "ratchet_session";
const SIGN_IN_COOKIE = "ratchet_sign_in";

export const githubCredentials = Config.all({
  id: Config.String("GITHUB_CLIENT_ID"),
  secret: Config.Redacted("GITHUB_CLIENT_SECRET"),
});

const AccessToken = Schema.fromJsonString(
  Schema.Struct({ access_token: Schema.RedactedFromValue(Schema.String) })
);

const GithubUser = Schema.fromJsonString(
  Schema.Struct({
    avatar_url: Schema.NullOr(Schema.String),
    id: Schema.Int,
    login: Schema.String,
  })
);

class ProfileUnavailable extends Schema.TaggedError<
  ProfileUnavailable,
  { readonly brand: unique symbol }
>()("ProfileUnavailable", { message: Schema.String }) {}

interface SignIn {
  readonly clientId: string;
  /** Trades the code GitHub sent back for the person's public profile. The access token is used once and dropped. */
  readonly profile: (exchange: {
    readonly code: string;
    readonly redirectUri: string;
    readonly verifier: string;
  }) => Effect.Effect<typeof GithubUser.Type, ProfileUnavailable>;
}

/** The GitHub OAuth app people sign in with. Without one, Ratchet runs with agents only. */
export class GithubApp extends Context.Service<
  GithubApp,
  Option.Option<SignIn>
>()("@ratchet/server/GithubApp") {
  static readonly layer = Layer.effect(
    GithubApp,
    Effect.gen(function* makeGithubApp() {
      const client = yield* HttpClient.HttpClient;
      const credentials = yield* Config.option(githubCredentials);

      return Option.map(credentials, ({ id, secret }): SignIn => ({
        clientId: id,
        profile: Effect.fnUntraced(
          function* profile({ code, redirectUri, verifier }) {
            const { access_token } = yield* client
              .execute(
                HttpClientRequest.post(
                  "https://github.com/login/oauth/access_token"
                ).pipe(
                  HttpClientRequest.setHeader("accept", "application/json"),
                  HttpClientRequest.bodyText(
                    JSON.stringify({
                      client_id: id,
                      client_secret: Redacted.value(secret),
                      code,
                      code_verifier: verifier,
                      redirect_uri: redirectUri,
                    }),
                    "application/json"
                  )
                )
              )
              .pipe(
                Effect.flatMap(({ text }) => text),
                Effect.flatMap(Schema.decodeUnknownEffect(AccessToken))
              );

            return yield* client
              .execute(
                HttpClientRequest.get("https://api.github.com/user").pipe(
                  HttpClientRequest.setHeaders({
                    authorization: `Bearer ${Redacted.value(access_token)}`,
                    "user-agent": "ratchet-release-tracker",
                  })
                )
              )
              .pipe(
                Effect.flatMap(({ text }) => text),
                Effect.flatMap(Schema.decodeUnknownEffect(GithubUser))
              );
          },
          Effect.timeout("15 seconds"),
          // The cause is named but not printed whole: a refused exchange can echo the request.
          Effect.mapError(
            ({ _tag }) =>
              new ProfileUnavailable({
                message: `GitHub did not return a profile (${_tag}).`,
              })
          )
        ),
      }));
    })
  );
}

/** Only paths on this site, so a sign-in link cannot send someone elsewhere afterwards. */
export const localPath = (path: string | null | undefined) =>
  path !== null && path !== undefined && /^\/(?![/\\])[\x21-\x7E]*$/u.test(path)
    ? path
    : "/dashboard";

export const sessionToken = ({ cookies }: HttpServerRequest.HttpServerRequest) =>
  cookies[SESSION_COOKIE] ?? null;

const cookie = (origin: string) =>
  ({
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secure: origin.startsWith("https:"),
  }) as const;

const challenge = (verifier: string) =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier)
    );

    return btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
  });

const failed = (origin: string) =>
  HttpServerResponse.redirect(`${origin}/sign-in-failed`);

/** Sends the browser to GitHub. No scopes, so Ratchet only ever sees a public profile. */
export const beginSignIn = Effect.gen(function* beginSignIn() {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const app = yield* GithubApp;
  const origin = originOf(request);

  if (Option.isNone(app)) {
    return failed(origin);
  }

  const next = localPath(new URL(request.url, origin).searchParams.get("next"));
  const state = yield* randomSecret("state");
  const verifier = yield* randomSecret("verifier");
  const target = new URL("https://github.com/login/oauth/authorize");
  target.searchParams.set("client_id", app.value.clientId);
  target.searchParams.set("redirect_uri", `${origin}/auth/github/callback`);
  target.searchParams.set("state", state);
  target.searchParams.set("code_challenge", yield* challenge(verifier));
  target.searchParams.set("code_challenge_method", "S256");

  return yield* HttpServerResponse.redirect(target).pipe(
    HttpServerResponse.setCookie(
      SIGN_IN_COOKIE,
      `${state}|${verifier}|${next}`,
      { ...cookie(origin), maxAge: "10 minutes" }
    )
  );
});

/** GitHub sends people back here with a code. */
export const finishSignIn = Effect.gen(function* finishSignIn() {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const app = yield* GithubApp;
  const origin = originOf(request);
  const { searchParams } = new URL(request.url, origin);
  const code = searchParams.get("code");
  const [state, verifier, next] = (request.cookies[SIGN_IN_COOKIE] ?? "").split("|");

  if (
    Option.isNone(app) ||
    code === null ||
    verifier === undefined ||
    state === undefined ||
    state === "" ||
    searchParams.get("state") !== state
  ) {
    return failed(origin);
  }

  const user = yield* app.value.profile({
    code,
    redirectUri: `${origin}/auth/github/callback`,
    verifier,
  });
  const store = yield* Store;

  const personId = yield* store.upsertPerson({
    avatarUrl: user.avatar_url,
    githubId: user.id,
    id: yield* randomSecret("person"),
    login: user.login,
  });

  const token = yield* randomSecret("session");

  yield* store.addSession({
    expiresAt:
      (yield* Clock.currentTimeMillis) + SESSION_DAYS * 24 * 60 * 60 * 1000,
    personId,
    tokenHash: yield* sha256(token),
  });

  return yield* HttpServerResponse.redirect(origin + localPath(next)).pipe(
    HttpServerResponse.setCookie(SESSION_COOKIE, token, {
      ...cookie(origin),
      maxAge: `${SESSION_DAYS} days`,
    }),
    Effect.flatMap(HttpServerResponse.expireCookie(SIGN_IN_COOKIE, cookie(origin)))
  );
}).pipe(
  Effect.catch((error) =>
    Effect.gen(function* explain() {
      yield* Effect.logWarning("GitHub sign-in failed", error);

      return failed(originOf(yield* HttpServerRequest.HttpServerRequest));
    })
  )
);

export const signOut = Effect.gen(function* signOut() {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const token = sessionToken(request);
  const origin = originOf(request);

  if (token !== null) {
    const store = yield* Store;
    yield* store.removeSession(yield* sha256(token));
  }

  return yield* HttpServerResponse.redirect(`${origin}/`, { status: 303 }).pipe(
    HttpServerResponse.expireCookie(SESSION_COOKIE, cookie(origin))
  );
});
