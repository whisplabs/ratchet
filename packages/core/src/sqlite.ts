import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { Effect, Layer } from "effect";

import { Sql, StorageUnavailable } from "./sql.js";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const migrate = (database: DatabaseSync) => {
  const applied = Number(
    database.prepare("PRAGMA user_version").get()?.user_version ?? 0
  );

  const files = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .toSorted();

  for (const [index, file] of files.entries()) {
    if (index >= applied) {
      database.exec(
        `BEGIN; ${readFileSync(new URL(file, MIGRATIONS), "utf8")} PRAGMA user_version = ${index + 1}; COMMIT;`
      );
    }
  }
};

const attempt = <A>(run: () => A) =>
  Effect.try({
    catch: (cause) =>
      new StorageUnavailable({
        message: `SQLite refused the operation: ${String(cause)}`,
      }),
    try: run,
  });

export const sqliteLayer = (path: string) =>
  Layer.effect(
    Sql,
    Effect.gen(function* openSqlite() {
      const database = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const opened = new DatabaseSync(path);
          migrate(opened);

          return opened;
        }),
        (opened) =>
          Effect.sync(() => {
            opened.close();
          })
      );

      return Sql.of({
        batch: (statements) =>
          attempt(() => {
            database.exec("BEGIN");

            try {
              for (const { params, sql } of statements) {
                database.prepare(sql).run(...params);
              }

              database.exec("COMMIT");
            } catch (error) {
              database.exec("ROLLBACK");
              throw error;
            }
          }),
        query: ({ params, sql }) =>
          attempt(() => database.prepare(sql).all(...params)),
      });
    })
  );
