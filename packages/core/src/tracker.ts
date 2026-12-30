import { Clock, Context, Duration, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { CallerAddress, GithubLookupLimit } from "./caller.js";
import { InboxItem } from "./contracts.js";
import type { Purpose } from "./github-tokens.js";
import { ProjectRef } from "./ref.js";
import { Registry, RegistryUnavailable } from "./registry.js";
import { hmacSha256 } from "./secrets.js";
import { Store } from "./store.js";
import type { InboxRow, WebhookRow } from "./store.js";
import { Version } from "./version.js";

const FRESH_FOR = Duration.toMillis("15 minutes");
// Sweeps run every 5 minutes, so this covers 1,500 projects every 15. It also stays under GitHub's
// secondary limit of 900 requests a minute even if every project is on GitHub.
const PROJECTS_PER_SWEEP = 500;
const HOOKS_PER_SWEEP = 200;
/** Stops a slow sweep before the next one starts. Unchecked projects stay first in line. */
const CHECK_BUDGET = "4 minutes";
/** Workers allow six open connections at once. */
const CONCURRENCY = 6;
const ITEMS_PER_DELIVERY = 50;
const MAX_FAILURES = 10;

export const toInboxItem = (row: InboxRow): typeof InboxItem.Type => ({
  bump:
    row.current_version === null
      ? "unknown"
      : Version.bump(row.current_version, row.version),
  current: row.current_version,
  notes: row.notes,
  prerelease: row.prerelease === 1,
  publishedAt: row.published_at,
  ref: row.project_key,
  seq: row.seq,
  url: row.url,
  version: row.version,
});

const encodeDelivery = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ cursor: Schema.Int, items: Schema.Array(InboxItem) })
  )
);

const makeTracker = Effect.gen(function* makeTracker() {
  const store = yield* Store;
  const registry = yield* Registry;
  const client = yield* HttpClient.HttpClient;
  const lookups = yield* GithubLookupLimit;

  const check = Effect.fn("Tracker.check")(function* check(
    ref: ProjectRef,
    etag: string | null,
    purpose: Purpose
  ) {
    const found = yield* registry.releases(ref, etag, purpose);

    yield* found._tag === "Unchanged"
      ? store.markChecked(ref.key)
      : store.saveReleases(ref.key, found.releases, found.etag);
  });

  /** Fetches upstream unless the stored copy is recent. */
  const ensureFresh = Effect.fn("Tracker.ensureFresh")(function* ensureFresh(
    ref: ProjectRef
  ) {
    const now = yield* Clock.currentTimeMillis;
    const project = yield* store.project(ref.key);

    const fresh =
      project !== undefined &&
      project.error === null &&
      project.checked_at !== null &&
      now - project.checked_at < FRESH_FOR;

    if (fresh) {
      return;
    }

    if (ref.provider === "github" && !(yield* lookups.take(yield* CallerAddress))) {
      return yield* new RegistryUnavailable({
        message:
          "Too many GitHub lookups from this address in the last minute. This project was not looked up. Projects you already watch are still checked. Wait 60 seconds, then retry it.",
        ref: ref.key,
      });
    }

    yield* check(ref, project?.etag ?? null, "agent");
  });

  const recheck = Effect.fnUntraced(function* recheck(
    key: string,
    etag: string | null
  ) {
    const ref = yield* Effect.fromResult(ProjectRef.parse(key));

    yield* check(ref, etag, "sweep").pipe(
      Effect.catchTags({
        ProjectNotFound: (error) => store.markFailed(key, error.message),
        RegistryUnavailable: (error) => store.markFailed(key, error.message),
      })
    );
  });

  const post = Effect.fnUntraced(function* post(hook: WebhookRow, body: string) {
    const signature = yield* hmacSha256(hook.secret, body);

    const request = HttpClientRequest.post(hook.url).pipe(
      HttpClientRequest.setHeaders({
        "user-agent": "ratchet-release-tracker",
        "x-ratchet-signature": `sha256=${signature}`,
      }),
      HttpClientRequest.bodyText(body, "application/json")
    );

    // Redirects are refused: following one could reach a host that addWebhook would have rejected.
    return yield* client.execute(request).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.timeout("10 seconds"),
      Effect.map(({ status }) =>
        status >= 200 && status < 300 ? null : `The endpoint answered HTTP ${status}.`
      ),
      Effect.catch(() =>
        Effect.succeed("The endpoint did not answer within 10 seconds.")
      )
    );
  });

  // A failed delivery leaves the hook's cursor alone, so the next sweep retries it.
  const deliver = Effect.fn("Tracker.deliver")(function* deliver(
    hook: WebhookRow
  ) {
    const end = yield* store.maxSeq;
    const rows = yield* store.inbox(hook.agent_id, hook.cursor, ITEMS_PER_DELIVERY);
    const last = rows.at(-1);

    if (last === undefined) {
      yield* store.settleWebhook(hook.id, { _tag: "Delivered", cursor: end });

      return;
    }

    const body = yield* encodeDelivery({
      cursor: last.seq,
      items: rows.map(toInboxItem),
    }).pipe(Effect.orDie);

    const error = yield* post(hook, body);

    yield* store.settleWebhook(
      hook.id,
      error === null
        ? { _tag: "Delivered", cursor: last.seq }
        : { _tag: "Failed", error }
    );
  });

  /** One polling pass: check the stalest watched projects, then push to webhooks. */
  const sweep = Effect.fn("Tracker.sweep")(function* sweep() {
    const now = yield* Clock.currentTimeMillis;
    const due = yield* store.dueProjects(PROJECTS_PER_SWEEP, now - FRESH_FOR);

    yield* Effect.forEach(
      due,
      ({ etag, key }) =>
        recheck(key, etag).pipe(
          Effect.catch((error) =>
            Effect.logError(`Could not check ${key}`, error)
          )
        ),
      { concurrency: CONCURRENCY, discard: true }
    ).pipe(
      Effect.timeoutOrElse({
        duration: CHECK_BUDGET,
        orElse: () =>
          Effect.logWarning(
            `Sweep stopped after ${CHECK_BUDGET} with projects left. They go first in the next one.`
          ),
      })
    );

    const hooks = yield* store.webhooksDue(MAX_FAILURES, HOOKS_PER_SWEEP);

    yield* Effect.forEach(
      hooks,
      (hook) =>
        deliver(hook).pipe(
          Effect.catch((error) =>
            Effect.logError(`Could not deliver webhook ${hook.id}`, error)
          )
        ),
      { concurrency: CONCURRENCY, discard: true }
    );

    yield* Effect.logInfo("Sweep finished", {
      due: due.length,
      hooks: hooks.length,
      ms: (yield* Clock.currentTimeMillis) - now,
    });

    return { checked: due.length, delivered: hooks.length };
  });

  return { ensureFresh, sweep } as const;
});

export class Tracker extends Context.Service<
  Tracker,
  Effect.Success<typeof makeTracker>
>()("@ratchet/core/Tracker") {
  static readonly layer = Layer.effect(Tracker, makeTracker);
}
