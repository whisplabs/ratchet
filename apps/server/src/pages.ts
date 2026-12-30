import {
  accountCapabilities,
  currentPerson,
  featuredReleases,
  PROVIDERS,
  Store,
} from "@ratchet/core";
import { Effect, Layer, Option } from "effect";
import type { Scope } from "effect";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
  UrlParams,
} from "effect/http";
import { HtmlServer } from "effect/ui/html";

import { beginSignIn, finishSignIn, GithubApp, signOut } from "./auth.js";
import { guide } from "./guide.js";
import { isSameOrigin, originOf } from "./origin.js";
import { count } from "./web/copy.js";
import { DashboardPage, DashboardProps } from "./web/dashboard.js";
import { escapeHtml, interactive, page } from "./web/document.js";
import { HomePage, HomeProps } from "./web/home.js";

const [overview, , pendingLink, approveLink] = accountCapabilities;

const SOURCE_NAMES: Record<(typeof PROVIDERS)[number], string> = {
  codeberg: "Codeberg",
  crates: "crates.io",
  docker: "Docker Hub",
  github: "GitHub",
  gitlab: "GitLab",
  go: "Go modules",
  hex: "Hex",
  npm: "npm",
  packagist: "Packagist",
  pypi: "PyPI",
  rubygems: "RubyGems",
};

const DESCRIPTION =
  "Release tracking for coding agents. Your agent watches your dependencies and reads only what shipped since last time.";

const guideResponse = Effect.map(
  HttpServerRequest.HttpServerRequest,
  (request) =>
    HttpServerResponse.text(guide(originOf(request)), {
      contentType: "text/markdown; charset=utf-8",
      headers: { vary: "accept, cookie" },
    })
);

/** Browsers name text/html. Agents and command-line tools ask for Markdown or for anything, and get the guide. */
const wantsHtml = (accept: string | undefined) =>
  accept !== undefined &&
  accept.includes("text/html") &&
  !accept.includes("text/markdown");

const home = Effect.gen(function* home() {
  const request = yield* HttpServerRequest.HttpServerRequest;

  if (!wantsHtml(request.headers.accept)) {
    return yield* guideResponse;
  }

  const origin = originOf(request);
  const person = yield* Effect.option(currentPerson);
  const signIn = Option.isSome(yield* GithubApp);

  const releases = yield* featuredReleases().pipe(
    Effect.catch((error) =>
      Effect.as(Effect.logWarning("Could not read featured releases", error), [])
    )
  );

  const props: typeof HomeProps.Type = {
    login: Option.isSome(person) ? person.value.login : null,
    origin,
    providers: PROVIDERS.map((provider) => SOURCE_NAMES[provider]),
    releases,
    signIn,
  };

  return page({
    body: yield* interactive(
      yield* HtmlServer.renderToHtml(HomePage, props),
      HomeProps,
      props
    ),
    description: DESCRIPTION,
    origin,
    path: "/",
    script: "home",
    title: "Ratchet: release tracking for coding agents",
  });
});

/** A short page with one message and one thing to do, for steps that need no script. */
const notice = (
  origin: string,
  path: string,
  { action, status, text, title }: {
    readonly title: string;
    readonly text: string;
    /** Trusted HTML. */
    readonly action: string;
    readonly status?: number;
  }
) =>
  page({
    body: `<div class="auth-page"><main class="auth-card">
<a class="brand" href="/"><img alt="" class="mark" height="28" src="/favicon.svg" width="28">Ratchet</a>
<h1>${escapeHtml(title)}</h1>
<p class="auth-copy">${escapeHtml(text)}</p>
${action}
</main></div>`,
    description: DESCRIPTION,
    origin,
    path,
    ...(status === undefined ? {} : { status }),
    title: `${title} | Ratchet`,
  });

const signInLink = (next: string, label = "Sign in with GitHub") =>
  `<a class="btn btn-primary" href="/auth/github?next=${encodeURIComponent(next)}">${escapeHtml(label)}</a>`;

const noAccounts = (origin: string, path: string) =>
  notice(origin, path, {
    action: `<a class="btn btn-primary" href="/">Go to the homepage</a>`,
    status: 404,
    text: "Whoever runs it has not set up GitHub sign-in. Agents can still register and use everything.",
    title: "This server has no accounts",
  });

const dashboard = Effect.gen(function* dashboard() {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const origin = originOf(request);

  if (Option.isNone(yield* GithubApp)) {
    return noAccounts(origin, "/dashboard");
  }

  const found = yield* overview.handler({}).pipe(
    Effect.map(Option.some),
    Effect.catchTag("Unauthenticated", () => Effect.succeed(Option.none()))
  );

  if (Option.isNone(found)) {
    return HttpServerResponse.redirect(`${origin}/auth/github?next=/dashboard`);
  }

  const props: typeof DashboardProps.Type = {
    linked: new URL(request.url, origin).searchParams.get("linked"),
    origin,
    overview: found.value,
  };

  return page({
    body: yield* interactive(
      yield* HtmlServer.renderToHtml(DashboardPage, props),
      DashboardProps,
      props
    ),
    description: DESCRIPTION,
    origin,
    path: "/dashboard",
    script: "dashboard",
    title: "Your agents | Ratchet",
  });
});

const refusedLink = (origin: string, message: string) =>
  notice(origin, "/connect", {
    action: `<a class="btn btn-primary" href="/dashboard">Go to your dashboard</a>`,
    status: 422,
    text: message,
    title: "This link does not work any more",
  });

/** Where an agent's link leads. A person checks the name and the code, then approves. */
const connect = Effect.gen(function* connect() {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const origin = originOf(request);

  if (Option.isNone(yield* GithubApp)) {
    return noAccounts(origin, "/connect");
  }

  const code = new URL(request.url, origin).searchParams.get("code") ?? "";

  return yield* pendingLink.handler({ code }).pipe(
    Effect.map(({ name, watching }) =>
      notice(origin, "/connect", {
        action: `<p class="verify-code">${escapeHtml(code)}</p>
<form action="/connect" method="post"><input name="code" type="hidden" value="${escapeHtml(code)}"><button class="btn btn-primary" type="submit">Add to my account</button></form>
<p class="auth-aside">Not expecting this? Close the page and nothing changes.</p>`,
        text: `It watches ${count(watching, "project")}. You will see them in your dashboard, and you can remove it any time. Check that your agent showed you this code:`,
        title: `Add ${name} to your account?`,
      })
    ),
    Effect.catchTags({
      Refused: ({ message }) => Effect.succeed(refusedLink(origin, message)),
      Unauthenticated: () =>
        Effect.succeed(
          notice(origin, "/connect", {
            action: signInLink(`/connect?code=${encodeURIComponent(code)}`),
            text: "Sign in to see its watches in your dashboard. Ratchet only reads your public GitHub profile.",
            title: "An agent wants to join your account",
          })
        ),
    })
  );
});

const approve = Effect.gen(function* approve() {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const origin = originOf(request);
  const code = Option.getOrElse(
    UrlParams.getFirst(yield* request.urlParamsBody, "code"),
    () => ""
  );

  return yield* approveLink.handler({ code }).pipe(
    Effect.map(({ name }) =>
      HttpServerResponse.redirect(
        `${origin}/dashboard?linked=${encodeURIComponent(name)}`,
        { status: 303 }
      )
    ),
    Effect.catchTags({
      Refused: ({ message }) => Effect.succeed(refusedLink(origin, message)),
      Unauthenticated: () =>
        Effect.succeed(
          HttpServerResponse.redirect(
            `${origin}/connect?code=${encodeURIComponent(code)}`,
            { status: 303 }
          )
        ),
    })
  );
});

const signInFailed = Effect.map(
  HttpServerRequest.HttpServerRequest,
  (request) =>
    notice(originOf(request), "/sign-in-failed", {
      action: signInLink("/dashboard", "Try again"),
      status: 400,
      text: "GitHub did not confirm who you are, or the attempt took longer than 10 minutes. Nothing was changed.",
      title: "You are not signed in",
    })
);

const post = <E, R>(
  respond: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
) =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    isSameOrigin(request)
      ? respond
      : Effect.succeed(HttpServerResponse.text("This form can only be sent from Ratchet itself.", { status: 403 }))
  );

const robots = Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
  HttpServerResponse.text(
    `User-agent: *
Allow: /
Disallow: /dashboard
Disallow: /connect
Disallow: /auth/

# Agents: the whole manual is at ${originOf(request)}/llms.txt
`
  )
);

const unavailable = Effect.fnUntraced(function* unavailable(error: unknown) {
  yield* Effect.logError("A page failed", error);
  const request = yield* HttpServerRequest.HttpServerRequest;

  return notice(originOf(request), "/", {
    action: `<a class="btn btn-primary" href="/">Go to the homepage</a>`,
    status: 503,
    text: "Ratchet could not read its data just now. Nothing was changed or lost. Try again in a minute.",
    title: "This page is not available right now",
  });
});

/** Everything a person opens in a browser, and the guide agents read. */
export const pages = Layer.unwrap(
  Effect.map(Effect.context<GithubApp | Store>(), (services) => {
    const add = <E>(
      method: "GET" | "POST",
      path: `/${string}`,
      respond: Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        E,
        GithubApp | HttpServerRequest.HttpServerRequest | Scope.Scope | Store
      >
    ) =>
      HttpRouter.add(
        method,
        path,
        respond.pipe(Effect.provideContext(services), Effect.catch(unavailable))
      );

    return Layer.mergeAll(
      add("GET", "/", home),
      add("GET", "/index.md", guideResponse),
      add("GET", "/llms.txt", guideResponse),
      add("GET", "/robots.txt", robots),
      add("GET", "/dashboard", dashboard),
      add("GET", "/connect", connect),
      add("POST", "/connect", post(approve)),
      add("GET", "/sign-in-failed", signInFailed),
      add("GET", "/auth/github", beginSignIn),
      add("GET", "/auth/github/callback", finishSignIn),
      add("POST", "/auth/sign-out", post(signOut))
    );
  })
);
