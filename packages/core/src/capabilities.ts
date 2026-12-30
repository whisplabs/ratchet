import { implement } from "@ratchet/capability";
import { Clock, Effect } from "effect";

import { currentAgent } from "./agent.js";
import * as contracts from "./contracts.js";
import { Manifest } from "./manifest.js";
import { ProjectRef } from "./ref.js";
import { PublicOrigin } from "./person.js";
import { randomCode, randomSecret, sha256 } from "./secrets.js";
import { Store } from "./store.js";
import { toInboxItem, Tracker } from "./tracker.js";
import { Version } from "./version.js";
import { newest, startWatching, watchViews } from "./watching.js";

const MAX_WEBHOOKS = 5;
const MAX_IMPORT = 50;

const register = implement(
  contracts.register,
  Effect.fnUntraced(function* registerAgent({ name, setupToken }) {
    const store = yield* Store;

    const personId =
      setupToken === undefined
        ? null
        : yield* store.takeSetupToken(yield* sha256(setupToken));

    if (personId === undefined) {
      return yield* new contracts.Refused({
        message:
          "That setup token has expired or was already used. No agent was created. Ask the person for a fresh prompt from their dashboard, or register without setupToken and call linkAccount.",
      });
    }

    const token = yield* randomSecret("rkt");
    const agentId = yield* randomSecret("agent");

    yield* store.createAgent({
      id: agentId,
      name,
      personId,
      tokenHash: yield* sha256(token),
    });

    return { agentId, token };
  })
);

const LINK_MINUTES = 15;

const whoami = implement(
  contracts.whoami,
  Effect.fnUntraced(function* describeAgent() {
    const { id, login, name } = yield* currentAgent;

    return { agentId: id, linkedTo: login, name };
  })
);

const linkAccount = implement(
  contracts.linkAccount,
  Effect.fnUntraced(function* startLink() {
    const agent = yield* currentAgent;

    if (agent.login !== null) {
      return yield* new contracts.Refused({
        message: `You are already linked to ${agent.login}'s account. Nothing to do.`,
      });
    }

    const store = yield* Store;
    const code = yield* randomCode;
    const now = yield* Clock.currentTimeMillis;

    yield* store.addLink({
      agentId: agent.id,
      code,
      expiresAt: now + LINK_MINUTES * 60_000,
    });

    const shown = `${code.slice(0, 4)}-${code.slice(4)}`;

    return {
      code: shown,
      expiresInMinutes: LINK_MINUTES,
      url: `${yield* PublicOrigin}/connect?code=${shown}`,
    };
  })
);

const watch = implement(contracts.watch, ({ projects }) =>
  Effect.flatMap(currentAgent, ({ id }) => startWatching(id, projects))
);

const importManifest = implement(
  contracts.importManifest,
  Effect.fnUntraced(function* importDependencies({ content, filename }) {
    const agent = yield* currentAgent;

    const parsed = yield* Effect.fromResult(
      Manifest.parse(filename, content)
    ).pipe(Effect.mapError((message) => new contracts.Refused({ message })));

    const requests = parsed.map(({ current, ref }) =>
      current === null ? { ref } : { current, ref }
    );

    const report = yield* startWatching(agent.id, requests.slice(0, MAX_IMPORT));

    return {
      ...report,
      skipped: requests.slice(MAX_IMPORT).map(({ ref }) => ref),
    };
  })
);

const unwatch = implement(
  contracts.unwatch,
  Effect.fnUntraced(function* stopWatching({ ref }) {
    const agent = yield* currentAgent;
    const store = yield* Store;
    const { key } = yield* Effect.fromResult(ProjectRef.parse(ref));
    yield* store.removeWatch(agent.id, key);

    return { ref: key };
  })
);

const listWatches = implement(
  contracts.listWatches,
  Effect.fnUntraced(function* viewWatches() {
    const agent = yield* currentAgent;

    return { watches: yield* watchViews(agent.id) };
  })
);

const inbox = implement(
  contracts.inbox,
  Effect.fnUntraced(function* readInbox({ after, limit = 20 }) {
    const agent = yield* currentAgent;
    const store = yield* Store;
    const start = after ?? agent.cursor;
    const rows = yield* store.inbox(agent.id, start, limit + 1);
    const items = rows.slice(0, limit).map(toInboxItem);

    return {
      cursor: items.at(-1)?.seq ?? start,
      hasMore: rows.length > limit,
      items,
    };
  })
);

const ack = implement(
  contracts.ack,
  Effect.fnUntraced(function* ackInbox({ cursor }) {
    const agent = yield* currentAgent;
    const store = yield* Store;
    const end = yield* store.maxSeq;

    if (cursor > end) {
      return yield* new contracts.Refused({
        message: `Cursor ${cursor} is past the newest release (${end}), so acking it would hide future releases. Your cursor is unchanged. Pass the cursor inbox returned.`,
      });
    }

    yield* store.ack(agent.id, cursor);

    return { cursor };
  })
);

const releases = implement(
  contracts.releases,
  Effect.fnUntraced(function* readReleases(input) {
    yield* currentAgent;
    const store = yield* Store;
    const tracker = yield* Tracker;
    const ref = yield* Effect.fromResult(ProjectRef.parse(input.ref));
    yield* tracker.ensureFresh(ref);
    const found = yield* store.releases(ref.key);
    const { includePrereleases = false, limit = 10, since } = input;

    return {
      ref: ref.key,
      releases: newest(found)
        .filter(
          ({ prerelease, version }) =>
            (includePrereleases || prerelease === 0) &&
            (since === undefined || (Version.compare(version, since) ?? 0) > 0)
        )
        .slice(0, limit)
        .map((row) => ({
          notes: row.notes,
          prerelease: row.prerelease === 1,
          publishedAt: row.published_at,
          url: row.url,
          version: row.version,
        })),
    };
  })
);

// Rejects IP literals and single-label or internal names, so a webhook cannot aim Ratchet at its own network.
const isPublicHttps = (input: string) => {
  if (!URL.canParse(input)) {
    return false;
  }

  const { hostname, password, protocol, username } = new URL(input);

  return (
    protocol === "https:" &&
    username === "" &&
    password === "" &&
    /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/u.test(hostname) &&
    !/\.(?:local|localhost|internal|home|lan|arpa)$/u.test(hostname)
  );
};

const addWebhook = implement(
  contracts.addWebhook,
  Effect.fnUntraced(function* createWebhook({ url }) {
    const agent = yield* currentAgent;
    const store = yield* Store;

    if (!isPublicHttps(url)) {
      return yield* new contracts.Refused({
        message:
          "Webhooks need a public https URL with a domain name and no credentials in it. Nothing was saved.",
      });
    }

    const hooks = yield* store.webhooks(agent.id);

    if (hooks.some((hook) => hook.url === url)) {
      return yield* new contracts.Refused({
        message:
          "That URL is already a webhook. Remove it first to get a new secret.",
      });
    }

    if (hooks.length >= MAX_WEBHOOKS) {
      return yield* new contracts.Refused({
        message: `An agent can have ${MAX_WEBHOOKS} webhooks. Nothing was saved. Remove one first.`,
      });
    }

    const id = yield* randomSecret("hook");
    const secret = yield* randomSecret("whsec");
    yield* store.addWebhook({ agentId: agent.id, id, secret, url });

    return { id, secret };
  })
);

const listWebhooks = implement(
  contracts.listWebhooks,
  Effect.fnUntraced(function* viewWebhooks() {
    const agent = yield* currentAgent;
    const store = yield* Store;
    const hooks = yield* store.webhooks(agent.id);

    return {
      webhooks: hooks.map(({ failures, id, last_error, url }) => ({
        failures,
        id,
        lastError: last_error,
        url,
      })),
    };
  })
);

const removeWebhook = implement(
  contracts.removeWebhook,
  Effect.fnUntraced(function* deleteWebhook({ id }) {
    const agent = yield* currentAgent;
    const store = yield* Store;
    yield* store.removeWebhook(agent.id, id);

    return { id };
  })
);

/** Every action Ratchet offers. HTTP, MCP, the CLI and the agent guide are all projected from this list. */
export const capabilities = [
  register,
  whoami,
  linkAccount,
  importManifest,
  watch,
  unwatch,
  listWatches,
  inbox,
  ack,
  releases,
  addWebhook,
  listWebhooks,
  removeWebhook,
] as const;
