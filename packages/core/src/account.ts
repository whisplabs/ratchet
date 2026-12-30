import { defineContract, implement } from "@ratchet/capability";
import { Clock, Effect, Schema } from "effect";

import { Overview } from "./account-views.js";
import { Refused, Unauthenticated, WatchFailure } from "./contracts.js";
import { currentPerson } from "./person.js";
import { ProjectRef } from "./ref.js";
import { randomSecret, sha256 } from "./secrets.js";
import { StorageUnavailable } from "./sql.js";
import { Store } from "./store.js";
import { startWatching, watchViews } from "./watching.js";

const SETUP_MINUTES = 15;

const Failure = Schema.Union([Unauthenticated, StorageUnavailable]);
const RefusableFailure = Schema.Union([
  Unauthenticated,
  StorageUnavailable,
  Refused,
]);

const AgentId = Schema.Struct({ agentId: Schema.String });
const Code = Schema.Struct({ code: Schema.String });

export const overviewContract = defineContract("overview", {
  annotations: { readOnly: true },
  description: "Your agents and what each one watches.",
  failure: Failure,
  input: Schema.Struct({}),
  output: Overview,
});

export const createSetupTokenContract = defineContract("createSetupToken", {
  annotations: {},
  description:
    "Create a one-time token that puts the next agent to register with it in your account.",
  failure: Failure,
  input: Schema.Struct({}),
  output: Schema.Struct({
    expiresInMinutes: Schema.Int,
    setupToken: Schema.String,
  }),
});

export const pendingLinkContract = defineContract("pendingLink", {
  annotations: { readOnly: true },
  description: "See which agent a link code belongs to, before approving it.",
  failure: RefusableFailure,
  input: Code,
  output: Schema.Struct({ name: Schema.String, watching: Schema.Int }),
});

export const approveLinkContract = defineContract("approveLink", {
  annotations: {},
  description: "Put the agent behind a link code in your account.",
  failure: RefusableFailure,
  input: Code,
  output: Schema.Struct({ name: Schema.String }),
});

export const removeAgentContract = defineContract("removeAgent", {
  annotations: { destructive: true },
  description:
    "Delete one of your agents with its watches and webhooks. Its token stops working.",
  failure: RefusableFailure,
  input: AgentId,
  output: AgentId,
});

export const watchForContract = defineContract("watchFor", {
  annotations: { openWorld: true },
  description: "Make one of your agents watch a project.",
  failure: RefusableFailure,
  input: Schema.Struct({
    agentId: Schema.String,
    current: Schema.optionalKey(Schema.String),
    ref: Schema.String,
  }),
  output: Schema.Struct({
    failed: Schema.Array(WatchFailure),
    watching: Schema.Array(Schema.String),
  }),
});

export const unwatchForContract = defineContract("unwatchFor", {
  annotations: { destructive: true },
  description: "Stop one of your agents watching a project.",
  failure: RefusableFailure,
  input: Schema.Struct({ agentId: Schema.String, ref: Schema.String }),
  output: Schema.Struct({ ref: Schema.String }),
});

/** Link codes are typed and read by people, so case, spaces and the dash do not matter. */
const normalizeCode = (code: string) =>
  code.toUpperCase().replaceAll(/[^A-Z]/gu, "");

const linkedAgent = Effect.fnUntraced(function* linkedAgent(code: string) {
  const store = yield* Store;
  const agent = yield* store.agentByLink(normalizeCode(code));

  return (
    agent ??
    (yield* new Refused({
      message:
        "That code has expired or was already used. Nothing changed. Ask your agent for a new link.",
    }))
  );
});

const ownAgent = Effect.fnUntraced(function* ownAgent(agentId: string) {
  const person = yield* currentPerson;
  const store = yield* Store;
  const agents = yield* store.agentsOf(person.id);

  return (
    agents.find(({ id }) => id === agentId) ??
    (yield* new Refused({
      message: "That agent is not in your account. Nothing changed.",
    }))
  );
});

const iso = (time: number) => new Date(time).toISOString();

const overview = implement(
  overviewContract,
  Effect.fnUntraced(function* readOverview() {
    const person = yield* currentPerson;
    const store = yield* Store;

    const agents = yield* Effect.forEach(
      yield* store.agentsOf(person.id),
      (agent) =>
        Effect.map(watchViews(agent.id), (watches) => ({
          createdAt: iso(agent.created_at),
          id: agent.id,
          name: agent.name,
          seenAt: agent.seen_at === null ? null : iso(agent.seen_at),
          watches,
        })),
      { concurrency: 4 }
    );

    return {
      agents,
      person: { avatarUrl: person.avatar_url, login: person.login },
    };
  })
);

const createSetupToken = implement(
  createSetupTokenContract,
  Effect.fnUntraced(function* makeSetupToken() {
    const person = yield* currentPerson;
    const store = yield* Store;
    const setupToken = yield* randomSecret("setup");
    const now = yield* Clock.currentTimeMillis;

    yield* store.addSetupToken({
      expiresAt: now + SETUP_MINUTES * 60_000,
      personId: person.id,
      tokenHash: yield* sha256(setupToken),
    });

    return { expiresInMinutes: SETUP_MINUTES, setupToken };
  })
);

const pendingLink = implement(
  pendingLinkContract,
  Effect.fnUntraced(function* readLink({ code }) {
    yield* currentPerson;
    const store = yield* Store;
    const agent = yield* linkedAgent(code);
    const watches = yield* store.watches(agent.id);

    return { name: agent.name, watching: watches.length };
  })
);

const approveLink = implement(
  approveLinkContract,
  Effect.fnUntraced(function* approve({ code }) {
    const person = yield* currentPerson;
    const store = yield* Store;
    const agent = yield* linkedAgent(code);
    yield* store.linkAgent(agent.id, person.id);

    return { name: agent.name };
  })
);

const removeAgent = implement(
  removeAgentContract,
  Effect.fnUntraced(function* remove({ agentId }) {
    const agent = yield* ownAgent(agentId);
    const store = yield* Store;
    yield* store.removeAgent(agent.id);

    return { agentId };
  })
);

const watchFor = implement(
  watchForContract,
  Effect.fnUntraced(function* watchForAgent({ agentId, current, ref }) {
    const agent = yield* ownAgent(agentId);

    return yield* startWatching(agent.id, [
      current === undefined ? { ref } : { current, ref },
    ]);
  })
);

const unwatchFor = implement(
  unwatchForContract,
  Effect.fnUntraced(function* unwatchForAgent({ agentId, ref }) {
    const agent = yield* ownAgent(agentId);
    const store = yield* Store;

    const { key } = yield* Effect.fromResult(ProjectRef.parse(ref)).pipe(
      Effect.mapError(({ message }) => new Refused({ message }))
    );

    yield* store.removeWatch(agent.id, key);

    return { ref: key };
  })
);

/** What the dashboard can do. These need a person's session, so they are not offered to agents. */
export const accountCapabilities = [
  overview,
  createSetupToken,
  pendingLink,
  approveLink,
  removeAgent,
  watchFor,
  unwatchFor,
] as const;
