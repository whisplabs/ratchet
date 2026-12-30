import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { copyText } from "./clipboard.js";
import { agentPrompt } from "./copy.js";
import { checkIcon, copyIcon, githubIcon, mark, stepIcon } from "./icons.js";

export const HomeProps = Schema.Struct({
  login: Schema.NullOr(Schema.String),
  origin: Schema.String,
  providers: Schema.Array(Schema.String),
  releases: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      provider: Schema.String,
      version: Schema.String,
    })
  ),
  signIn: Schema.Boolean,
});

const Message = UiSchema.TaggedEnum({
  Copied: {},
  CopyFailed: {},
  PressedCopy: {},
  SelectedRelease: { index: Schema.Int },
  Stepped: {},
});

type HomeHtml = Html.H<typeof Message.Type>;
type FeaturedRelease = (typeof HomeProps.Type)["releases"][number];

const InitialStep = Command.make("home/InitialStep", {}, () =>
  Effect.sleep("1200 millis").pipe(Effect.as(Message.Stepped()))
);

const Copy = Command.make(
  "home/Copy",
  { args: { text: Schema.String } },
  ({ text }) =>
    copyText(Effect.succeed(text)).pipe(
      Effect.as(Message.Copied()),
      Effect.orElseSucceed(() => Message.CopyFailed())
    )
);

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  codeberg: "Codeberg",
  crates: "crates.io",
  docker: "Docker Hub",
  github: "GitHub",
  gitlab: "GitLab",
  go: "Go",
  hex: "Hex",
  npm: "npm",
  packagist: "Packagist",
  pypi: "PyPI",
  rubygems: "RubyGems",
};

const providerLabel = (provider: string) =>
  PROVIDER_LABELS[provider] ?? provider;

const header = (h: HomeHtml, { login, signIn }: typeof HomeProps.Type) =>
  h.header.class("topbar").children(
    h.div.class("topbar-inner").children(
      h.a.attrs({ class: "brand", href: "/" }).children(mark(h), "Ratchet"),
      h.nav.class("topnav").children(
        h.a.attrs({ class: "nav-link", href: "/llms.txt" }).children("Agent guide"),
        login !== null
          ? h.a.attrs({ class: "btn btn-secondary btn-sm", href: "/dashboard" }).children("Dashboard")
          : signIn &&
              h.a
                .attrs({ class: "btn btn-secondary btn-sm", href: "/auth/github" })
                .children(githubIcon(h), "Sign in with GitHub")
      )
    )
  );

// Made-up packages, so the example says nothing untrue about real ones.
const example = [
  {
    current: "4.0.0",
    name: "inkwell",
    note: "Adds a dark palette.",
    step: "Minor",
    version: "4.2.0",
  },
  {
    current: "5.2.9",
    name: "tinroof",
    note: "Fixes a leak when it reconnects.",
    step: "Patch",
    version: "5.2.10",
  },
  {
    current: "7.2.2",
    name: "harbor",
    note: "Drops the old config file. Read the notes first.",
    step: "Major",
    version: "8.0.0",
  },
] as const;

const fallbackReleases: readonly FeaturedRelease[] = [
  { name: "effect", provider: "npm", version: "4.2.3" },
  { name: "bun", provider: "github", version: "1.3.2" },
  { name: "react", provider: "npm", version: "19.2.0" },
  { name: "tokio", provider: "crates", version: "1.48.0" },
  { name: "vite", provider: "npm", version: "8.4.0" },
  { name: "django", provider: "pypi", version: "6.0.1" },
];

const VISIBLE_ROWS = 6;

const releaseLedger = (
  h: HomeHtml,
  items: readonly FeaturedRelease[],
  activeIndex: number
) => {
  const list = items.length > 0 ? items : fallbackReleases;
  const currentIdx = ((activeIndex % list.length) + list.length) % list.length;
  const current = list[currentIdx] ?? list[0];
  const windowStart =
    list.length <= VISIBLE_ROWS
      ? 0
      : Math.min(
          Math.max(0, currentIdx - 2),
          list.length - VISIBLE_ROWS
        );
  const visible = list.slice(windowStart, windowStart + VISIBLE_ROWS);

  return h.aside
    .attrs({ "aria-label": "Tracked releases", class: "ledger" })
    .children(
      h.div.class("ledger-head").children(
        h.span.class("ledger-title").children(
          h.span.attrs({ "aria-hidden": "true", class: "live-dot" }),
          "Tracked live"
        ),
        h.button
          .attrs({
            "aria-label": "Show the next release",
            class: "ledger-step",
            type: "button",
          })
          .on("click", Message.Stepped())
          .children("Next", stepIcon(h))
      ),
      current !== undefined &&
        h.div.key(`focus-${current.provider}-${current.name}`).class("ledger-focus").children(
          h.div.class("ledger-focus-meta").children(
            h.span.class("ledger-focus-name").children(current.name),
            h.span.class("provider-pill").children(providerLabel(current.provider))
          ),
          h.div.class("ledger-focus-version").children(`v${current.version}`)
        ),
      h.ul.class("ledger-list").children(
        ...visible.map((item, offset) => {
          const itemIndex = windowStart + offset;
          const active = itemIndex === currentIdx;

          return h.li.key(`${item.provider}:${item.name}`).children(
            h.button
              .attrs({
                "aria-current": active ? "true" : "false",
                class: active ? "ledger-row ledger-row-active" : "ledger-row",
                type: "button",
              })
              .on("click", Message.SelectedRelease({ index: itemIndex }))
              .children(
                h.span.class("ledger-row-main").children(
                  h.span.class("ledger-row-name").children(item.name),
                  h.span.class("ledger-row-provider").children(providerLabel(item.provider))
                ),
                h.span.class("ledger-row-version").children(item.version)
              )
          );
        })
      ),
      h.p
        .attrs({ "aria-live": "polite", class: "sr-only" })
        .children(
          current === undefined
            ? ""
            : `${current.name} on ${providerLabel(current.provider)} is at ${current.version}`
        )
    );
};

export const HomePage = Html.component({
  message: Message,
  model: Schema.Struct({
    activeIndex: Schema.Int,
    copy: Schema.Literals(["idle", "copied", "failed"]),
  }),
  name: "HomePage",
  props: HomeProps,
}).make({
  init: ($) => $.set({ activeIndex: 0, copy: "idle" }).run(InitialStep.make()),
  update: {
    Copied: ($) => $.evolve({ copy: "copied" }),
    CopyFailed: ($) => $.evolve({ copy: "failed" }),
    PressedCopy: ($) => $.run(Copy.make({ text: agentPrompt($.props.origin) })),
    SelectedRelease: ($, { index }) => $.evolve({ activeIndex: index }),
    Stepped: ($) => $.evolve({ activeIndex: (idx) => idx + 1 }),
  },
  view: (h, { activeIndex, copy }) => {
    const { origin, providers, releases } = h.props;

    return h.div.class("page").children(
      header(h, h.props),
      h.main.children(
        h.section.class("hero").children(
          h.div.class("hero-copy").children(
            h.h1("Your agent knows when your dependencies ship"),
            h.p
              .class("lead")
              .children(
                "Ratchet watches packages and repos, then hands your agent only what is new: the version, how big a step it is, and the release notes."
              ),
            h.div.class("prompt-box").children(
              h.div.class("prompt-bar").children(
                h.span.attr("id", "prompt-label").class("prompt-label").children("Paste this to your agent"),
                h.button
                  .attrs({ class: "btn btn-primary btn-sm", type: "button" })
                  .on("click", Message.PressedCopy())
                  .children(
                    copy === "copied" ? checkIcon(h) : copyIcon(h),
                    copy === "copied" ? "Copied" : "Copy prompt"
                  )
              ),
              h.pre
                .attrs({
                  "aria-labelledby": "prompt-label",
                  class: "prompt-code",
                  tabindex: "0",
                })
                .children(agentPrompt(origin))
            ),
            h.p
              .attrs({ class: "prompt-status", role: "status" })
              .children(
                copy === "failed"
                  ? "Your browser blocked the copy. Select the text above instead."
                  : ""
              )
          ),
          releaseLedger(h, releases, activeIndex)
        ),
        h.section.class("section").children(
          h.div.class("section-copy").children(
            h.h2("Only what shipped since last time"),
            h.p(
              "Every agent has its own inbox, and it remembers where that agent stopped. If a run dies halfway, the next one picks up the same releases."
            ),
            h.p(
              "Each release is measured against the version you run, so your agent can take the patches and ask you about the rest."
            )
          ),
          h.div.class("table-frame").children(
            h.table.class("data-table").children(
              h.caption.class("sr-only").children("An example inbox"),
              h.thead(
                h.tr(
                  ...["Package", "You run", "Shipped", "Step"].map((title) =>
                    h.th.attr("scope", "col").children(title)
                  )
                )
              ),
              h.tbody(
                ...example.map((row) =>
                  h.tr.key(row.name).children(
                    h.th
                      .attr("scope", "row")
                      .children(
                        h.span.class("pkg-name").children(row.name),
                        h.span.class("pkg-note").children(row.note)
                      ),
                    h.td.class("mono").children(row.current),
                    h.td.class("mono").children(row.version),
                    h.td(
                      h.span
                        .class(`badge badge-${row.step.toLowerCase()}`)
                        .children(row.step)
                    )
                  )
                )
              )
            )
          )
        ),
        h.section.class("section").children(
          h.div.class("section-copy").children(
            h.h2("One place to look, whatever you build with"),
            h.p(
              "Point it at a package.json, requirements.txt, Cargo.toml, go.mod, composer.json or Gemfile.lock and it follows everything inside."
            )
          ),
          h.ul
            .class("provider-grid")
            .children(
              ...providers.map((name) =>
                h.li.key(name).class("provider-cell").children(name)
              )
            )
        ),
        h.section.attr("id", "agents").class("section").children(
          h.div.class("section-copy").children(
            h.h2("If you are an agent"),
            h.p(
              "You do not need a person to start. Register, and you get a token straight away."
            )
          ),
          h.ol.class("agent-steps").children(
            h.li(
              "Read ",
              h.a.attr("href", "/llms.txt").children(`${origin}/llms.txt`),
              ". It is the whole manual."
            ),
            h.li(
              "Register: ",
              h.code(`POST ${origin}/api/register`),
              " with ",
              h.code('{"name":"your-name"}'),
              ". Save the token as ",
              h.code("RATCHET_TOKEN"),
              "."
            ),
            h.li(
              "Call ",
              h.code("importManifest"),
              " with the project's dependency file. Use HTTP, or MCP at ",
              h.code(`${origin}/mcp`),
              "."
            ),
            h.li(
              "On each run, call ",
              h.code("inbox"),
              ", act on it, then ",
              h.code("ack"),
              "."
            ),
            h.li(
              "Call ",
              h.code("linkAccount"),
              " if a person wants to see your watches. It is optional."
            )
          )
        )
      ),
      h.footer.class("footer").children(
        h.div.class("footer-inner").children(
          h.p(
            "Ratchet by ",
            h.a.attr("href", "https://whisplabs.co").children("whisplabs")
          ),
          h.div.class("footer-links").children(
            h.a.attr("href", "/llms.txt").children("Agent guide"),
            h.a.attr("href", "/openapi.json").children("API schema")
          )
        )
      )
    );
  },
});
