import { implement } from "@ratchet/capability";
import { Effect, Result } from "effect";

import { currentAgent } from "./agent.js";
import * as contracts from "./contracts.js";
import { Manifest } from "./manifest.js";
import { ProjectRef } from "./ref.js";
import { newestFirst } from "./registry.js";
import { randomSecret, sha256 } from "./secrets.js";
import { Store } from "./store.js";
import type { ReleaseRow } from "./store.js";
import { toInboxItem, Tracker } from "./tracker.js";
import { Version } from "./version.js";

const MAX_WATCHES = 1000;
const MAX_WEBHOOKS = 5;
const MAX_IMPORT = 50;

type WatchRequest = (typeof contracts.watch.input.Type)["projects"][number];

const newest = (rows: readonly ReleaseRow[]) =>
  rows.toSorted((left, right) =>
    newestFirst(
      { publishedAt: left.published_at, version: left.version },
      { publishedAt: right.published_at, version: right.version }
    )
  );

const top = (versions: readonly string[]) =>
  versions
    .filter((version) => Version.parse(version) !== undefined)
    .reduce<string | null>(
      (best, version) =>
        best === null || (Version.compare(version, best) ?? 0) > 0
          ? version
          : best,
      null
    );

/**
 * The highest version, which can differ from the newest when old lines get patches.
 * Names that start with the number win, so `12.3.1` beats `preview-react19`.
 */
const highest = (versions: readonly string[]) =>
  top(versions.filter((version) => /^v?\d/iu.test(version))) ??
  top(versions) ??
  versions[0] ??
  null;

const startWatching = Effect.fn("startWatching")(function* startWatching(
  requests: readonly WatchRequest[]
) {
  const agent = yield* currentAgent;
  const store = yield* Store;
  const tracker = yield* Tracker;
  const existing = yield* store.watches(agent.id);

  if (existing.length + requests.length > MAX_WATCHES) {
    return yield* new contracts.Refused({
      message: `An agent can watch ${MAX_WATCHES} projects and you watch ${existing.length}. Nothing was added. Unwatch some first.`,
    });
  }

  const outcomes = yield* Effect.forEach(
    requests,
    (request) =>
      Effect.fromResult(ProjectRef.parse(request.ref)).pipe(
        Effect.tap(tracker.ensureFresh),
        Effect.map((ref) => ({ ref, request })),
        Effect.catchTags({
          InvalidRef: (error) => Effect.fail(error),
          ProjectNotFound: (error) => Effect.fail(error),
          RegistryUnavailable: (error) => Effect.fail(error),
        }),
        Effect.result
      ),
    { concurrency: 5 }
  );

  const failed: (typeof contracts.WatchFailure.Type)[] = [];
  const ready = new Map<string, WatchRequest>();

  for (const [index, outcome] of outcomes.entries()) {
    if (Result.isSuccess(outcome)) {
      ready.set(outcome.success.ref.key, outcome.success.request);
    } else if (outcome.failure._tag === "StorageUnavailable") {
      return yield* outcome.failure;
    } else {
      failed.push({
        error: outcome.failure._tag,
        message: outcome.failure.message,
        ref: requests[index]?.ref ?? outcome.failure.ref,
      });
    }
  }

  yield* store.upsertWatches(
    agent.id,
    Array.from(ready, ([key, request]) => ({
      current: request.current ?? null,
      includePrereleases: request.includePrereleases ?? false,
      key,
      versionPrefix: request.versionPrefix ?? "",
    }))
  );

  return { failed, watching: [...ready.keys()] };
});

const register = implement(
  contracts.register,
  Effect.fnUntraced(function* registerAgent({ name }) {
    const store = yield* Store;
    const token = yield* randomSecret("rkt");
    const agentId = yield* randomSecret("agent");

    yield* store.createAgent({
      id: agentId,
      name,
      tokenHash: yield* sha256(token),
    });

    return { agentId, token };
  })
);

const watch = implement(contracts.watch, ({ projects }) =>
  startWatching(projects)
);

const importManifest = implement(
  contracts.importManifest,
  Effect.fnUntraced(function* importDependencies({ content, filename }) {
    yield* currentAgent;

    const parsed = yield* Effect.fromResult(
      Manifest.parse(filename, content)
    ).pipe(Effect.mapError((message) => new contracts.Refused({ message })));

    const requests = parsed.map(({ current, ref }) =>
      current === null ? { ref } : { current, ref }
    );

    const report = yield* startWatching(requests.slice(0, MAX_IMPORT));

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
    const store = yield* Store;
    const rows = yield* store.watches(agent.id);

    const watches = yield* Effect.forEach(rows, (row) =>
      Effect.map(store.releases(row.project_key), (found) => {
        const latest = highest(
          newest(found)
            .filter(
              ({ prerelease, version }) =>
                version.startsWith(row.version_prefix) &&
                (row.include_prereleases === 1 || prerelease === 0)
            )
            .map(({ version }) => version)
        );

        return {
          behind:
            latest === null || row.current_version === null
              ? null
              : Version.bump(row.current_version, latest),
          checkedAt:
            row.checked_at === null
              ? null
              : new Date(row.checked_at).toISOString(),
          current: row.current_version,
          error: row.error,
          includePrereleases: row.include_prereleases === 1,
          latest,
          ref: row.project_key,
          versionPrefix: row.version_prefix,
        };
      })
    );

    return { watches };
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
