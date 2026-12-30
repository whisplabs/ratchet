import { Overview } from "@ratchet/core/account-views";
import { Effect, Schema, Stream } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AccountClient } from "./account-client.js";
import { copyText } from "./clipboard.js";
import { agentPrompt, count, day } from "./copy.js";
import { checkIcon, copyIcon, mark } from "./icons.js";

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
        h.span.class("pkg-name mono").children(watch.ref),
        watch.error !== null && h.span.class("pkg-error").children(watch.error)
      ),
    h.td.class("mono muted-cell").children(watch.current ?? "Not set"),
    h.td.class("mono").children(watch.latest ?? "None yet"),
    h.td(
      watch.behind !== null &&
        h.span
          .class(`badge badge-${watch.behind}`)
          .children(STEP[watch.behind])
    ),
    h.td.class("row-action").children(
      h.button
        .attrs({
          "aria-label": `Stop watching ${watch.ref}`,
          class: "text-btn",
          type: "button",
        })
        .disabled(busy)
        .on("click", Message.PressedUnwatch({ agentId: agent.id, ref: watch.ref }))
        .children("Stop watching")
    )
  );

const removal = (h: DashboardHtml, agent: AgentRow, asking: boolean, busy: boolean) =>
  asking
    ? h.div.class("confirm-bar").children(
        h.p(
          `Remove ${agent.name}? Its token stops working and its watches are deleted.`
        ),
        h.div.class("confirm-actions").children(
          h.button
            .attrs({ class: "btn btn-danger btn-sm", type: "button" })
            .disabled(busy)
            .on("click", Message.PressedRemove({ agentId: agent.id }))
            .children("Remove agent"),
          h.button
            .attrs({ class: "btn btn-secondary btn-sm", type: "button" })
            .on("click", Message.CancelledRemove())
            .children("Keep it")
        )
      )
    : h.button
        .attrs({ class: "text-btn text-btn-danger", type: "button" })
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
    .class("agent-card")
    .children(
      h.div.class("agent-head").children(
        h.div.class("agent-title-group").children(
          h.h2(agent.name),
          h.p.class("agent-meta").children(
            agent.seenAt === null
              ? "Has not checked in yet"
              : `Last active ${day(agent.seenAt)}`
          )
        ),
        !model.removing && removal(h, agent, false, model.busy)
      ),
      model.removing && removal(h, agent, true, model.busy),
      sorted.length === 0
        ? h.p
            .class("agent-empty")
            .children(
              "Not watching anything yet. Add a project below, or ask your agent to import a dependency file."
            )
        : h.div.class("table-scroll").children(
            h.table.class("data-table").children(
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
        .class("agent-add")
        .on("submit", Message.SubmittedRef({ agentId: agent.id }))
        .children(
          h.label
            .attrs({ class: "add-label", for: `add-${agent.id}` })
            .children("Watch project"),
          h.input
            .attrs({
              autocomplete: "off",
              class: "text-input",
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
            .attrs({ class: "btn btn-primary btn-sm", type: "submit" })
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

    return h.div.class("page dashboard").children(
      h.header.class("topbar").children(
        h.div.class("topbar-inner").children(
          h.a.attrs({ class: "brand", href: "/" }).children(mark(h), "Ratchet"),
          h.nav.class("topnav").children(
            h.span.class("person").children(
              person.avatarUrl !== null &&
                h.img.attrs({
                  alt: "",
                  class: "avatar",
                  height: "24",
                  src: person.avatarUrl,
                  width: "24",
                }),
              person.login
            ),
            h.form
              .attrs({ action: "/auth/sign-out", method: "post" })
              .children(
                h.button
                  .attrs({ class: "btn btn-secondary btn-sm", type: "submit" })
                  .children("Sign out")
              )
          )
        )
      ),
      h.main.class("dashboard-main").children(
        linked !== null &&
          h.p
            .attrs({ class: "banner banner-ok", role: "status" })
            .children(`${linked} is now in your account.`),
        error !== null &&
          h.p.attrs({ class: "banner banner-error", role: "alert" }).children(error),
        h.div.class("dash-head").children(
          h.h1(
            watches.length === 0
              ? agents.length === 0
                ? "Connect your first agent"
                : "Nothing is being watched yet"
              : behind === 0
                ? "Everything is up to date"
                : `${behind} of ${count(watches.length, "project")} ${behind === 1 ? "is" : "are"} behind`
          ),
          h.button
            .attrs({
              "aria-busy": busy ? "true" : "false",
              class: "btn btn-secondary btn-sm",
              type: "button",
            })
            .disabled(busy)
            .on("click", Message.PressedRefresh())
            .children(
              busy && h.span.attrs({ "aria-hidden": "true", class: "spinner spinner-sm" }),
              busy && h.span.class("sr-only").children("Refreshing"),
              "Refresh"
            )
        ),
        ...agents.map((agent) =>
          agentSection(h, agent, {
            busy,
            draft: drafts[agent.id] ?? "",
            removing: removing === agent.id,
          })
        ),
        h.section.class("connect-card").children(
          h.div.class("connect-head").children(
            h.h2(
              agents.length === 0
                ? "Paste a prompt to your agent"
                : "Connect another agent"
            ),
            h.p(
              "The copied prompt carries a one-time setup token, so the agent appears here as soon as it registers. It works once, for 15 minutes."
            )
          ),
          h.div.class("prompt-box").children(
            h.div.class("prompt-bar").children(
              h.span.class("prompt-label").children("One-time setup prompt"),
              h.button
                .attrs({ class: "btn btn-primary btn-sm", type: "button" })
                .disabled(h.isRunning(CopyPrompt))
                .on("click", Message.PressedCopy())
                .children(
                  waitingSince !== null ? checkIcon(h) : copyIcon(h),
                  waitingSince === null ? "Copy prompt" : "Copy a new prompt"
                )
            ),
            h.pre
              .attrs({ class: "prompt-code", tabindex: "0" })
              .children(agentPrompt(origin, "added when you copy"))
          ),
          waitingSince !== null &&
            h.p
              .attrs({ class: "waiting", role: "status" })
              .children(
                h.span.attrs({ "aria-hidden": "true", class: "spinner" }),
                "Copied. Paste it to your agent and it will appear here."
              ),
          h.p
            .class("connect-aside")
            .children(
              "Already have an agent running? Ask it to call ",
              h.code("linkAccount"),
              " and open the link it gives you."
            )
        )
      )
    );
  },
});
