import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { Store } from "../src/index.js";
import type { UpstreamRelease } from "../src/registry.js";
import { sqliteLayer } from "../src/sqlite.js";

const layer = Store.layer.pipe(Layer.provide(sqliteLayer(":memory:")));

describe("saveReleases", () => {
  it.effect("keeps every field and the publication order across chunks", () =>
    Effect.gen(function* test() {
      const store = yield* Store;

      // Newest first, and about 2.4 MB of notes, which is several chunks.
      const found = Array.from({ length: 120 }, (_, index): UpstreamRelease => ({
        notes: index === 0 ? null : `"quoted" \n é ${"x".repeat(20_000)}`,
        prerelease: index % 2 === 0,
        publishedAt: index === 1 ? null : "2026-01-01T00:00:00Z",
        url: `https://example.com/${index}`,
        version: `1.0.${120 - index}`,
      }));

      yield* store.saveReleases("npm:widget", found, "etag");
      yield* store.saveReleases("npm:widget", found, "etag");

      const rows = (yield* store.releases("npm:widget")).toSorted(
        (left, right) => right.seq - left.seq
      );

      expect(
        rows.map((row) => ({
          notes: row.notes,
          prerelease: row.prerelease === 1,
          publishedAt: row.published_at,
          url: row.url,
          version: row.version,
        }))
      ).toEqual(found);
    }).pipe(Effect.provide(layer))
  );
});
