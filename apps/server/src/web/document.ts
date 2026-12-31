import { Effect, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import type { HtmlServer } from "effect/ui/html";

import { HANDOFF_ID, handoffOf, ROOT_ID } from "./handoff.js";

export const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const POLICY = [
  "default-src 'self'",
  "img-src 'self' https://avatars.githubusercontent.com",
  "style-src 'self' 'unsafe-inline'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

interface Page {
  readonly title: string;
  readonly description: string;
  readonly origin: string;
  readonly path: string;
  readonly body: string;
  /** Browser entry under /assets, if the page is interactive. */
  readonly script?: string;
  readonly status?: number;
}

export const page = ({
  body,
  description,
  origin,
  path,
  script,
  status = 200,
  title,
}: Page) =>
  HttpServerResponse.text(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="theme-color" content="#fafafa">
<link rel="canonical" href="${escapeHtml(origin + path)}">
<link rel="alternate" type="text/markdown" href="${escapeHtml(origin)}/index.md" title="Ratchet's guide for agents, in Markdown">
<link rel="describedby" href="/llms.txt">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:image" content="${escapeHtml(origin)}/card.png">
<link rel="preload" as="font" type="font/woff2" href="/assets/fonts/geist-latin-v6.woff2" crossorigin>
<link rel="preload" as="font" type="font/woff2" href="/assets/fonts/geist-mono-latin-v6.woff2" crossorigin>
<link rel="stylesheet" href="/assets/site.css">
${script === undefined ? "" : `<script type="module" src="/assets/${script}.js"></script>`}
</head>
<body>
${body}
</body>
</html>`,
    {
      contentType: "text/html; charset=utf-8",
      headers: {
        "cache-control": "private, no-cache",
        "content-security-policy": POLICY,
        "referrer-policy": "strict-origin-when-cross-origin",
        "x-content-type-options": "nosniff",
        vary: "accept, cookie",
      },
      status,
    }
  );

/** A rendered component, with what the browser needs to take over from there. */
export const interactive = <Props>(
  { html, state }: Pick<HtmlServer.Rendered<unknown>, "html" | "state">,
  schema: Schema.Codec<Props, unknown>,
  props: Props
) =>
  Schema.encodeEffect(handoffOf(schema))({ props, state }).pipe(
    Effect.orDie,
    Effect.map(
      (handoff) => `<div id="${ROOT_ID}">${html}</div>
<script type="application/json" id="${HANDOFF_ID}">${handoff.replaceAll("<", "\\u003c")}</script>`
    )
  );
