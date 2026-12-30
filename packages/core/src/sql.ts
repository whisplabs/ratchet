import { Context, Schema } from "effect";
import type { Effect } from "effect";

export type SqlValue = string | number | null;

export interface Statement {
  readonly sql: string;
  readonly params: readonly SqlValue[];
}

export class StorageUnavailable extends Schema.TaggedError<
  StorageUnavailable,
  { readonly brand: unique symbol }
>()(
  "StorageUnavailable",
  { message: Schema.String },
  { httpApiStatus: 503 }
) {}

/** The one database seam. The Worker backs it with D1, the local server and tests with node:sqlite. */
export interface SqlService {
  readonly query: (
    statement: Statement
  ) => Effect.Effect<readonly unknown[], StorageUnavailable>;
  /** Runs every statement in one transaction. */
  readonly batch: (
    statements: readonly Statement[]
  ) => Effect.Effect<void, StorageUnavailable>;
}

export class Sql extends Context.Service<Sql, SqlService>()(
  "@ratchet/core/Sql"
) {}

export const sql = (
  text: string,
  ...params: readonly SqlValue[]
): Statement => ({ params, sql: text });
