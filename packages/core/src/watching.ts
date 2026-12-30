import { Effect, Result } from "effect";

import * as contracts from "./contracts.js";
import { ProjectRef } from "./ref.js";
import { newestFirst } from "./registry.js";
import { Store } from "./store.js";
import type { VersionRow } from "./store.js";
import { Tracker } from "./tracker.js";
import { Version } from "./version.js";

const MAX_WATCHES = 1000;

type WatchRequest = (typeof contracts.watch.input.Type)["projects"][number];

export const newest = <Row extends Pick<VersionRow, "published_at" | "version">>(
  rows: readonly Row[]
) =>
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
export const highest = (versions: readonly string[]) =>
  top(versions.filter((version) => /^v?\d/iu.test(version))) ??
  top(versions) ??
  versions[0] ??
  null;

export const startWatching = Effect.fn("startWatching")(function* startWatching(
  agentId: string,
  requests: readonly WatchRequest[]
) {
  const store = yield* Store;
  const tracker = yield* Tracker;
  const existing = yield* store.watches(agentId);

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
    agentId,
    Array.from(ready, ([key, request]) => ({
      current: request.current ?? null,
      includePrereleases: request.includePrereleases ?? false,
      key,
      versionPrefix: request.versionPrefix ?? "",
    }))
  );

  return { failed, watching: [...ready.keys()] };
});

/** One agent's watches with the latest version of each and how far behind it is. */
export const watchViews = Effect.fn("watchViews")(function* watchViews(
  agentId: string
) {
  const store = yield* Store;
  const rows = yield* store.watches(agentId);

  return yield* Effect.forEach(rows, (row) =>
    Effect.map(store.versions(row.project_key), (found) => {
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
    }),
    { concurrency: 8 }
  );
});
