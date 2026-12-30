import { Effect } from "effect";

import { ProjectRef } from "./ref.js";
import { Store } from "./store.js";
import { Tracker } from "./tracker.js";
import { highest, newest } from "./watching.js";

/** Projects the homepage shows. Checked on every sweep whether or not anyone watches them. */
const FEATURED = [
  "npm:effect",
  "github:oven-sh/bun",
  "npm:react",
  "pypi:django",
  "crates:tokio",
  "npm:vite",
  "rubygems:rails",
  "npm:typescript",
  "packagist:laravel/framework",
  "pypi:fastapi",
  "hex:phoenix",
  "github:denoland/deno",
] as const;

const refs = Effect.forEach(FEATURED, (key) =>
  Effect.fromResult(ProjectRef.parse(key))
).pipe(Effect.orDie);

/** Looks up featured projects that are due. A registry that is down keeps its last known version. */
export const refreshFeatured = Effect.fn("refreshFeatured")(
  function* refreshFeatured() {
    const tracker = yield* Tracker;

    yield* Effect.forEach(
      yield* refs,
      (ref) =>
        tracker
          .ensureFresh(ref)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning(`Could not check featured ${ref.key}`, error)
            )
          ),
      { concurrency: 4, discard: true }
    );
  }
);

/** The latest stable version of each featured project that has been looked up. */
export const featuredReleases = Effect.fn("featuredReleases")(
  function* featuredReleases() {
    const store = yield* Store;

    const found = yield* Effect.forEach(
      yield* refs,
      (ref) =>
        Effect.map(store.versions(ref.key), (rows) => {
          const version = highest(
            newest(rows.filter(({ prerelease }) => prerelease === 0)).map(
              (row) => row.version
            )
          );

          return version === null
            ? []
            : [
                {
                  name: ref.name.split("/").at(-1) ?? ref.name,
                  provider: ref.provider,
                  version: version.replace(/^\D+/u, ""),
                },
              ];
        }),
      { concurrency: 6 }
    );

    return found.flat();
  }
);
