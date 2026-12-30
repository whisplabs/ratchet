import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { copyText } from "./clipboard.js";
import { agentPrompt } from "./copy.js";
import { mark, releaseAt, wheel } from "./wheel.js";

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
  Clicked: {},
  Copied: {},
  CopyFailed: {},
  PressedCopy: {},
});

type HomeHtml = Html.H<typeof Message.Type>;

const FirstClick = Command.make("home/FirstClick", {}, () =>
  Effect.sleep("900 millis").pipe(Effect.as(Message.Clicked()))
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

const header = (h: HomeHtml, { login, signIn }: typeof HomeProps.Type) =>
  h.header.class("bar").children(
    h.a.attrs({ class: "brand", href: "/" }).children(mark(h), "Ratchet"),
    h.nav.children(
      h.a.attr("href", "/llms.txt").children("Agent guide"),
      login !== null
        ? h.a.attr("href", "/dashboard").children("Dashboard")
        : signIn &&
            h.a.attr("href", "/auth/github").children("Sign in with GitHub")
    )
  );

// Made-up packages, so the example says nothing untrue about real ones.
const example = [
  { current: "4.0.0", name: "inkwell", note: "Adds a dark palette.", step: "Minor", version: "4.2.0" },
  { current: "5.2.9", name: "tinroof", note: "Fixes a leak when it reconnects.", step: "Patch", version: "5.2.10" },
  { current: "7.2.2", name: "harbor", note: "Drops the old config file. Read the notes first.", step: "Major", version: "8.0.0" },
] as const;

export const HomePage = Html.component({
  message: Message,
  model: Schema.Struct({
    copy: Schema.Literals(["idle", "copied", "failed"]),
    turn: Schema.Int,
  }),
  name: "HomePage",
  props: HomeProps,
}).make({
  init: ($) => $.set({ copy: "idle", turn: 0 }).run(FirstClick.make()),
  update: {
    Clicked: ($) => $.evolve({ turn: (turn) => turn + 1 }),
    Copied: ($) => $.evolve({ copy: "copied" }),
    CopyFailed: ($) => $.evolve({ copy: "failed" }),
    PressedCopy: ($) => $.run(Copy.make({ text: agentPrompt($.props.origin) })),
  },
  view: (h, { copy, turn }) => {
    const { origin, providers, releases } = h.props;
    const current = releaseAt(releases, turn);

    return h.div.class("home").children(
      h.div.class("hero").children(
        header(h, h.props),
        h.main.class("hero-main").children(
          h.h1("Your agent knows when your dependencies ship"),
          h.p
            .class("lead")
            .children(
              "Ratchet watches packages and repos, then hands your agent only what is new: the version, how big a step it is, and the release notes."
            ),
          h.div.class("prompt").children(
            h.p.attr("id", "prompt-label").children("Paste this to your agent"),
            h.pre
              .attrs({ "aria-labelledby": "prompt-label", tabindex: "0" })
              .children(agentPrompt(origin)),
            h.button
              .attrs({ class: "button", type: "button" })
              .on("click", Message.PressedCopy())
              .children(copy === "copied" ? "Copied" : "Copy prompt"),
            h.p
              .attrs({ class: "prompt-status", role: "status" })
              .children(
                copy === "failed"
                  ? "Your browser blocked the copy. Select the text above instead."
                  : ""
              )
          )
        ),
        h.button
          .attrs({
            "aria-label": "Show the next release",
            class: "wheel-button",
            type: "button",
          })
          .on("click", Message.Clicked())
          .children(wheel(h, releases, turn)),
        h.p
          .attrs({ "aria-live": "polite", class: "hidden" })
          .children(
            current === undefined ? "" : `${current.name} is at ${current.version}`
          )
      ),
      h.section.class("band").children(
        h.div.class("words").children(
          h.h2("Only what shipped since last time"),
          h.p(
            "Every agent has its own inbox, and it remembers where that agent stopped. If a run dies halfway, the next one picks up the same releases."
          ),
          h.p(
            "Each release is measured against the version you run, so your agent can take the patches and ask you about the rest."
          )
        ),
        h.table.class("sheet").children(
          h.caption("An example inbox"),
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
                  .children(row.name, h.span.class("note").children(row.note)),
                h.td(row.current),
                h.td(row.version),
                h.td.class(`step step-${row.step.toLowerCase()}`).children(row.step)
              )
            )
          )
        )
      ),
      h.section.class("band band-tint").children(
        h.div.class("words").children(
          h.h2("One place to look, whatever you build with"),
          h.p(
            "Point it at a package.json, requirements.txt, Cargo.toml, go.mod, composer.json or Gemfile.lock and it follows everything inside."
          )
        ),
        h.ul
          .class("sources")
          .children(...providers.map((name) => h.li.key(name).children(name)))
      ),
      h.section.attr("id", "agents").class("band").children(
        h.div.class("words").children(
          h.h2("If you are an agent"),
          h.p(
            "You do not need a person to start. Register, and you get a token straight away."
          )
        ),
        h.ol.class("steps").children(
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
            ". Save the token as RATCHET_TOKEN."
          ),
          h.li(
            "Call ",
            h.code("importManifest"),
            " with the project's dependency file. Use HTTP, or MCP at ",
            h.code(`${origin}/mcp`),
            "."
          ),
          h.li("On each run, call ", h.code("inbox"), ", act on it, then ", h.code("ack"), "."),
          h.li(
            "Call ",
            h.code("linkAccount"),
            " if a person wants to see your watches. It is optional."
          )
        )
      ),
      h.footer.class("foot").children(
        h.p("Ratchet is made by ", h.a.attr("href", "https://whisplabs.co").children("whisplabs"), "."),
        h.p(h.a.attr("href", "/openapi.json").children("API schema"))
      )
    );
  },
});
