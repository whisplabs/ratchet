import type { HttpServerRequest } from "effect/http";

/** The address the caller used, such as https://ratchet.example. */
export const originOf = ({
  headers,
}: Pick<HttpServerRequest.HttpServerRequest, "headers">) => {
  const host = headers.host ?? "localhost";

  const scheme =
    headers["x-forwarded-proto"] ??
    (/^(?:localhost|127\.)/u.test(host) ? "http" : "https");

  return `${scheme}://${host}`;
};

/** False for a form or script on another site, which must not act with this site's cookies. */
export const isSameOrigin = (request: HttpServerRequest.HttpServerRequest) =>
  request.method === "GET" || request.headers.origin === originOf(request);
