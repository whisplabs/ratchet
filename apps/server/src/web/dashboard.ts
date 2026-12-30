import { Overview } from "@ratchet/core/account-views";
import { Effect, Schema, Stream } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AccountClient } from "./account-client.js";
import { copyText } from "./clipboard.js";
import { agentPrompt, count, day } from "./copy.js";
import { mark } from "./wheel.js";

type AgentRow = (typeof Overview.Type)["agents"][number];
type WatchRow = AgentRow["watches"][number];

export const DashboardProps = Schema.Struct({
  linked: Schema.NullOr(Schema.String),
  origin: Schema.String,
  overview: Overview,
});

const Message = UiSchema.TaggedEnum({
  CancelledRemove: {},
  Copied: {},
  EditedRef: { agentId: Schema.String, ref: Schema.String },
  Failed: { message: Schema.String },
  Loaded: { overview: Overview },
  PressedAskRemove: { agentId: Schema.String },
  PressedCopy: {},
  PressedRefresh: {},
  PressedRemove: { agentId: Schema.String },
  PressedUnwatch: { agentId: Schema.String, ref: Schema.String },
  SubmittedRef: { agentId: Schema.String },
});

type DashboardHtml = Html.H<typeof Message.Type>;

const Change = Schema.Union([
  Schema.TaggedStruct("Refresh", {}),
  Schema.TaggedStruct("Remove", { agentId: Schema.String }),
  Schema.TaggedStruct("Unwatch", { agentId: Schema.String, ref: Schema.String }),
  Schema.TaggedStruct("Watch", { agentId: Schema.String, ref: Schema.String }),
]);

/** Makes one change, then reads everything again, so the page always shows what the server has. */
const Apply = Command.make(
  "dashboard/Apply",
  { args: { change: Change } },
  ({ change }) =>
    Effect.gen(function* apply() {
      if (change._tag === "Remove") {
        yield* AccountClient.removeAgent({ agentId: change.agentId });
      } else if (change._tag === "Unwatch") {
        yield* AccountClient.unwatchFor({ agentId: change.agentId, ref: change.ref });
      } else if (change._tag === "Watch") {
        yield* AccountClient.watchFor({ agentId: change.agentId, ref: change.ref });
      }

      return Message.Loaded({ overview: yield* AccountClient.overview });
    }).pipe(Effect.catch(({ message }) => Effect.succeed(Message.Failed({ message }))))
);

const CopyPrompt = Command.make(
  "dashboard/CopyPrompt",
  { args: { origin: Schema.String } },
  ({ origin }) =>
    copyText(
      Effect.map(AccountClient.createSetupToken, (token) =>
        agentPrompt(origin, token)
      )
    ).pipe(
      Effect.as(Message.Copied()),
      Effect.orElseSucceed(() =>
        Message.Failed({
          message:
            "The prompt was not copied. Check that you are still signed in and that this page may use the clipboard, then try again.",
        })
      )
    )
);

const STEP: Record<NonNullable<WatchRow["behind"]>, string> = {
  major: "Major",
  minor: "Minor",
  none: "Up to date",
  patch: "Patch",
  prerelease: "Prerelease",
  unknown: "Unknown",
};

const ORDER = ["major", "minor", "patch", "prerelease", "unknown", null, "none"];

const isBehind = ({ behind }: WatchRow) =>
  behind !== null && behind !== "none" && behind !== "unknown";

const watchRow = (h: DashboardHtml, agent: AgentRow, watch: WatchRow, busy: boolean) =>
  h.tr.key(watch.ref).children(
    h.th
      .attr("scope", "row")
      .children(
        watch.ref,
        watch.error !== null && h.span.class("note").children(watch.error)
      ),
    h.td(watch.current ?? "Not set"),
    h.td(watch.latest ?? "None yet"),
    h.td
      .class(`step step-${watch.behind ?? "unset"}`)
      .children(watch.behind === null ? "" : STEP[watch.behind]),
    h.td.class("row-action").children(
      h.button
        .attrs({
          "aria-label": `Stop watching ${watch.ref}`,
          class: "quiet",
          type: "button",
        })
        .disabled(busy)
        .on("click", Message.PressedUnwatch({ agentId: agent.id, ref: watch.ref }))
        .children("Stop watching")
    )
  );

const removal = (h: DashboardHtml, agent: AgentRow, asking: boolean, busy: boolean) =>
  asking
    ? h.div.class("confirm").children(
        h.p(
          `Remove ${agent.name}? Its token stops working and its watches are deleted.`
        ),
        h.button
          .attrs({ class: "button button-danger", type: "button" })
          .disabled(busy)
          .on("click", Message.PressedRemove({ agentId: agent.id }))
          .children("Remove agent"),
        h.button
          .attrs({ class: "quiet", type: "button" })
          .on("click", Message.CancelledRemove())
          .children("Keep it")
      )
    : h.button
        .attrs({ class: "quiet", type: "button" })
        .on("click", Message.PressedAskRemove({ agentId: agent.id }))
        .children("Remove agent");

const agentSection = (
  h: DashboardHtml,
  agent: AgentRow,
  model: {
    readonly draft: string;
    readonly removing: boolean;
    readonly busy: boolean;
  }
) => {
  const sorted = agent.watches.toSorted(
    (left, right) => ORDER.indexOf(left.behind) - ORDER.indexOf(right.behind)
  );

  return h.section
    .key(agent.id)
    .attr("aria-label", agent.name)
    .class("agent")
    .children(
      h.div.class("agent-head").children(
        h.h2(agent.name),
        h.p(
          agent.seenAt === null
            ? "Has not checked in yet"
            : `Last active ${day(agent.seenAt)}`
        ),
        removal(h, agent, model.removing, model.busy)
      ),
      sorted.length === 0
        ? h.p
            .class("empty")
            .children(
              "Not watching anything yet. Add a project below, or ask your agent to import a dependency file."
            )
        : h.div.class("sheet-scroll").children(
            h.table.class("sheet").children(
              h.thead(
                h.tr(
                  ...["Project", "You run", "Latest", "Step"].map((title) =>
                    h.th.attr("scope", "col").children(title)
                  ),
                  h.td("")
                )
              ),
              h.tbody(
                ...sorted.map((watch) => watchRow(h, agent, watch, model.busy))
              )
            )
          ),
      h.form
        .class("add")
        .on("submit", Message.SubmittedRef({ agentId: agent.id }))
        .children(
          h.label
            .attr("for", `add-${agent.id}`)
            .children("Watch another project"),
          h.input
            .attrs({
              autocomplete: "off",
              id: `add-${agent.id}`,
              name: "ref",
              placeholder: "npm:react or a project URL",
              type: "text",
            })
            .value(model.draft)
            .on("input", ({ value }) =>
              Message.EditedRef({ agentId: agent.id, ref: value })
            ),
          h.button
            .attrs({ class: "button button-plain", type: "submit" })
            .disabled(model.busy || model.draft.trim() === "")
            .children("Watch")
        )
    );
};

export const DashboardPage = Html.component({
  message: Message,
  model: Schema.Struct({
    /** After a prompt is copied: how many agents there were, until one more shows up. */
    waitingSince: Schema.NullOr(Schema.Int),
    drafts: Schema.Record(Schema.String, Schema.String),
    error: Schema.NullOr(Schema.String),
    overview: Overview,
    removing: Schema.NullOr(Schema.String),
  }),
  name: "DashboardPage",
  props: DashboardProps,
}).make({
  init: ({ props }) => ({
    waitingSince: null,
    drafts: {},
    error: null,
    overview: props.overview,
    removing: null,
  }),
  update: {
    CancelledRemove: ($) => $.evolve({ removing: null }),
    Copied: ($) =>
      $.evolve({
        error: null,
        waitingSince: $.model.overview.agents.length,
      }),
    EditedRef: ($, { agentId, ref }) =>
      $.evolve({ drafts: (drafts) => ({ ...drafts, [agentId]: ref }) }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Loaded: ($, { overview }) =>
      $.evolve({
        error: null,
        overview,
        waitingSince: (since) =>
          since !== null && overview.agents.length > since ? null : since,
      }),
    PressedAskRemove: ($, { agentId }) => $.evolve({ removing: agentId }),
    PressedCopy: ($) => $.run(CopyPrompt.make({ origin: $.props.origin })),
    PressedRefresh: ($) => $.run(Apply.make({ change: { _tag: "Refresh" } })),
    PressedRemove: ($, { agentId }) =>
      $.evolve({ removing: null }).run(
        Apply.make({ change: { _tag: "Remove", agentId } })
      ),
    PressedUnwatch: ($, { agentId, ref }) =>
      $.run(Apply.make({ change: { _tag: "Unwatch", agentId, ref } })),
    SubmittedRef: ($, { agentId }) => {
      const ref = ($.model.drafts[agentId] ?? "").trim();

      return ref === ""
        ? $.model
        : $.evolve({ drafts: (drafts) => ({ ...drafts, [agentId]: "" }) }).run(
            Apply.make({ change: { _tag: "Watch", agentId, ref } })
          );
    },
  },
  subscriptions: ({ model }) => [
    model.waitingSince !== null &&
      Subscription.make(
        "dashboard/NewAgent",
        Stream.tick("4 seconds").pipe(
          Stream.drop(1),
          // Setup tokens last 15 minutes, so there is nothing to wait for after that.
          Stream.take(225),
          Stream.map(() => Message.PressedRefresh())
        )
      ),
  ],
  view: (h, { drafts, error, overview, removing, waitingSince }) => {
    const { agents, person } = overview;
    const { linked, origin } = h.props;
    const watches = agents.flatMap((agent) => agent.watches);
    const behind = watches.filter(isBehind).length;
    const busy = h.isRunning(Apply);

    return h.div.class("dashboard").children(
      h.header.class("bar").children(
        h.a.attrs({ class: "brand", href: "/" }).children(mark(h), "Ratchet"),
        h.nav.children(
          h.span.class("person").children(
            person.avatarUrl !== null &&
              h.img.attrs({
                alt: "",
                height: "28",
                src: person.avatarUrl,
                width: "28",
              }),
            person.login
          ),
          h.form
            .attrs({ action: "/auth/sign-out", method: "post" })
            .children(h.button.attr("type", "submit").children("Sign out"))
        )
      ),
      h.main.children(
        linked !== null &&
          h.p
            .attrs({ class: "notice", role: "status" })
            .children(`${linked} is now in your account.`),
        error !== null &&
          h.p.attrs({ class: "notice notice-bad", role: "alert" }).children(error),
        h.div.class("summary").children(
          h.h1(
            watches.length === 0
              ? agents.length === 0
                ? "Connect your first agent"
                : "Nothing is being watched yet"
              : behind === 0
                ? "Everything with a known version is up to date"
                : `${behind} of ${count(watches.length, "project")} ${behind === 1 ? "is" : "are"} behind`
          ),
          h.button
            .attrs({ class: "quiet", type: "button" })
            .disabled(busy)
            .on("click", Message.PressedRefresh())
            .children(busy ? "Updating" : "Refresh")
        ),
        ...agents.map((agent) =>
          agentSection(h, agent, {
            busy,
            draft: drafts[agent.id] ?? "",
            removing: removing === agent.id,
          })
        ),
        h.section.class("connect-agent").children(
          h.h2(agents.length === 0 ? "Paste a prompt to your agent" : "Connect another agent"),
          h.p(
            "The copied prompt carries a one-time setup token, so the agent shows up here as soon as it registers. It works once, for 15 minutes."
          ),
          h.pre.attr("tabindex", "0").children(agentPrompt(origin, "added when you copy")),
          h.button
            .attrs({ class: "button", type: "button" })
            .disabled(h.isRunning(CopyPrompt))
            .on("click", Message.PressedCopy())
            .children(waitingSince === null ? "Copy prompt" : "Copy a new prompt"),
          waitingSince !== null &&
            h.p
              .attrs({ class: "waiting", role: "status" })
              .children(
                h.span.attrs({ "aria-hidden": "true", class: "spinner" }),
                "Copied. Paste it to your agent and it will appear here."
              ),
          h.p
            .class("aside")
            .children(
              "Already have an agent running? Ask it to call linkAccount and open the link it gives you."
            )
        )
      )
    );
  },
});
