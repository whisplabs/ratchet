import { Clock, Context, Effect, Layer, Schema } from "effect";

import type { UpstreamRelease } from "./registry.js";
import { sql, Sql, StorageUnavailable } from "./sql.js";
import type { SqlValue, Statement } from "./sql.js";

/** Well under D1's 2 MB limit for one value, even if every character takes three bytes. */
const CHUNK_LENGTH = 500_000;

/** JSON arrays of the items in order, each short enough to bind as one parameter. */
const jsonChunks = (items: readonly unknown[]) => {
  const chunks: string[] = [];
  let current: string[] = [];
  let length = 0;

  for (const item of items) {
    const text = JSON.stringify(item);

    if (length + text.length > CHUNK_LENGTH && current.length > 0) {
      chunks.push(`[${current.join(",")}]`);
      current = [];
      length = 0;
    }

    current.push(text);
    length += text.length + 1;
  }

  return current.length === 0 ? chunks : [...chunks, `[${current.join(",")}]`];
};

const Flag = Schema.Literals([0, 1]);
const NullableString = Schema.NullOr(Schema.String);

const AgentRow = Schema.Struct({
  cursor: Schema.Int,
  id: Schema.String,
  name: Schema.String,
});
export type Agent = typeof AgentRow.Type;

const ReleaseRow = Schema.Struct({
  notes: NullableString,
  prerelease: Flag,
  project_key: Schema.String,
  published_at: NullableString,
  seq: Schema.Int,
  url: Schema.String,
  version: Schema.String,
});
export type ReleaseRow = typeof ReleaseRow.Type;

const InboxRow = Schema.Struct({
  ...ReleaseRow.fields,
  current_version: NullableString,
});
export type InboxRow = typeof InboxRow.Type;

const ProjectRow = Schema.Struct({
  checked_at: Schema.NullOr(Schema.Int),
  error: NullableString,
  etag: NullableString,
  key: Schema.String,
});

const WatchRow = Schema.Struct({
  checked_at: Schema.NullOr(Schema.Int),
  current_version: NullableString,
  error: NullableString,
  include_prereleases: Flag,
  project_key: Schema.String,
  version_prefix: Schema.String,
});
export type WatchRow = typeof WatchRow.Type;

const WebhookRow = Schema.Struct({
  agent_id: Schema.String,
  cursor: Schema.Int,
  failures: Schema.Int,
  id: Schema.String,
  last_error: NullableString,
  secret: Schema.String,
  url: Schema.String,
});
export type WebhookRow = typeof WebhookRow.Type;

export interface NewWatch {
  readonly key: string;
  readonly current: string | null;
  readonly includePrereleases: boolean;
  readonly versionPrefix: string;
}

const MATCHES_WATCH = `
  r.seq > w.start_seq
  AND (w.include_prereleases = 1 OR r.prerelease = 0)
  AND substr(r.version, 1, length(w.version_prefix)) = w.version_prefix`;

const makeStore = Effect.gen(function* makeStore() {
  const database = yield* Sql;

  const rows = <S extends Schema.Top & { readonly DecodingServices: never }>(
    schema: S,
    text: string,
    ...params: readonly SqlValue[]
  ) => {
    const decode = Schema.decodeUnknownEffect(Schema.Array(schema));

    return database.query(sql(text, ...params)).pipe(
      Effect.flatMap((found) =>
        decode(found).pipe(
          Effect.mapError(
            (cause) =>
              new StorageUnavailable({
                message: `Stored rows do not match the expected schema: ${String(cause)}`,
              })
          )
        )
      )
    );
  };

  const run = (text: string, ...params: readonly SqlValue[]) =>
    database.batch([sql(text, ...params)]);

  const maxSeq = rows(
    Schema.Struct({ seq: Schema.Int }),
    "SELECT COALESCE(MAX(seq), 0) AS seq FROM releases"
  ).pipe(Effect.map(([row]) => row?.seq ?? 0));

  return {
    ack: (agentId: string, cursor: number) =>
      run("UPDATE agents SET cursor = ? WHERE id = ?", cursor, agentId),
    addWebhook: (hook: {
      readonly agentId: string;
      readonly id: string;
      readonly secret: string;
      readonly url: string;
    }) =>
      Effect.flatMap(maxSeq, (cursor) =>
        run(
          "INSERT INTO webhooks (id, agent_id, url, secret, cursor) VALUES (?, ?, ?, ?, ?)",
          hook.id,
          hook.agentId,
          hook.url,
          hook.secret,
          cursor
        )
      ),
    agentByTokenHash: (hash: string) =>
      rows(
        AgentRow,
        "SELECT id, name, cursor FROM agents WHERE token_hash = ?",
        hash
      ).pipe(Effect.map(([agent]) => agent)),
    createAgent: (agent: {
      readonly id: string;
      readonly name: string;
      readonly tokenHash: string;
    }) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        run(
          "INSERT INTO agents (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)",
          agent.id,
          agent.name,
          agent.tokenHash,
          now
        )
      ),
    /** Watched projects that have waited longest for a check. */
    dueProjects: (limit: number, before: number) =>
      rows(
        ProjectRow,
        `SELECT key, checked_at, error, etag FROM projects p
         WHERE EXISTS (SELECT 1 FROM watches w WHERE w.project_key = p.key)
           AND (checked_at IS NULL OR checked_at < ?)
         ORDER BY checked_at ASC LIMIT ?`,
        before,
        limit
      ),
    inbox: (agentId: string, after: number, limit: number) =>
      rows(
        InboxRow,
        `SELECT r.*, w.current_version FROM releases r
         JOIN watches w ON w.project_key = r.project_key
         WHERE w.agent_id = ? AND r.seq > ? AND ${MATCHES_WATCH}
         ORDER BY r.seq ASC LIMIT ?`,
        agentId,
        after,
        limit
      ),
    markChecked: (key: string) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        run(
          "UPDATE projects SET checked_at = ?, error = NULL WHERE key = ?",
          now,
          key
        )
      ),
    markFailed: (key: string, error: string) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        run(
          "UPDATE projects SET checked_at = ?, error = ? WHERE key = ?",
          now,
          error,
          key
        )
      ),
    maxSeq,
    project: (key: string) =>
      rows(
        ProjectRow,
        "SELECT key, checked_at, error, etag FROM projects WHERE key = ?",
        key
      ).pipe(Effect.map(([project]) => project)),
    releases: (key: string) =>
      rows(ReleaseRow, "SELECT * FROM releases WHERE project_key = ?", key),
    removeWatch: (agentId: string, key: string) =>
      run(
        "DELETE FROM watches WHERE agent_id = ? AND project_key = ?",
        agentId,
        key
      ),
    removeWebhook: (agentId: string, id: string) =>
      run("DELETE FROM webhooks WHERE agent_id = ? AND id = ?", agentId, id),
    /** Records a successful check. Oldest releases go first so sequence follows publication. */
    saveReleases: (
      key: string,
      found: readonly UpstreamRelease[],
      etag: string | null
    ) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        database.batch([
          sql(
            `INSERT INTO projects (key, checked_at, etag) VALUES (?, ?, ?)
             ON CONFLICT (key) DO UPDATE SET checked_at = excluded.checked_at, etag = excluded.etag, error = NULL`,
            key,
            now,
            etag
          ),
          ...jsonChunks(found.toReversed()).map(
            (items): Statement =>
              sql(
                `INSERT INTO releases (project_key, version, published_at, prerelease, url, notes)
                 SELECT ?, value ->> 'version', value ->> 'publishedAt', value ->> 'prerelease', value ->> 'url', value ->> 'notes'
                 FROM json_each(?) WHERE true ORDER BY key
                 ON CONFLICT (project_key, version) DO NOTHING`,
                key,
                items
              )
          ),
        ])
      ),
    settleWebhook: (
      id: string,
      outcome:
        | { readonly _tag: "Delivered"; readonly cursor: number }
        | { readonly _tag: "Failed"; readonly error: string }
    ) =>
      outcome._tag === "Delivered"
        ? run(
            "UPDATE webhooks SET cursor = ?, failures = 0, last_error = NULL WHERE id = ?",
            outcome.cursor,
            id
          )
        : run(
            "UPDATE webhooks SET failures = failures + 1, last_error = ? WHERE id = ?",
            outcome.error,
            id
          ),
    /** Re-watching keeps the original start, so pending inbox items survive a settings change. */
    upsertWatches: (agentId: string, watches: readonly NewWatch[]) =>
      Effect.flatMap(maxSeq, (start) =>
        database.batch(
          watches.map((watch) =>
            sql(
              `INSERT INTO watches (agent_id, project_key, current_version, include_prereleases, version_prefix, start_seq)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT (agent_id, project_key) DO UPDATE SET
                 current_version = COALESCE(excluded.current_version, current_version),
                 include_prereleases = excluded.include_prereleases,
                 version_prefix = excluded.version_prefix`,
              agentId,
              watch.key,
              watch.current,
              watch.includePrereleases ? 1 : 0,
              watch.versionPrefix,
              start
            )
          )
        )
      ),
    watches: (agentId: string) =>
      rows(
        WatchRow,
        `SELECT w.project_key, w.current_version, w.include_prereleases, w.version_prefix, p.checked_at, p.error
         FROM watches w JOIN projects p ON p.key = w.project_key
         WHERE w.agent_id = ? ORDER BY w.project_key`,
        agentId
      ),
    webhooks: (agentId: string) =>
      rows(WebhookRow, "SELECT * FROM webhooks WHERE agent_id = ?", agentId),
    webhooksDue: (maxFailures: number, limit: number) =>
      rows(
        WebhookRow,
        "SELECT * FROM webhooks WHERE failures < ? AND cursor < (SELECT COALESCE(MAX(seq), 0) FROM releases) ORDER BY cursor ASC LIMIT ?",
        maxFailures,
        limit
      ),
  } as const;
});

export class Store extends Context.Service<
  Store,
  Effect.Success<typeof makeStore>
>()("@ratchet/core/Store") {
  static readonly layer = Layer.effect(Store, makeStore);
}
