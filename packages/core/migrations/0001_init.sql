CREATE TABLE agents (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  cursor INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE projects (
  key TEXT PRIMARY KEY NOT NULL,
  checked_at INTEGER,
  error TEXT,
  etag TEXT
);
CREATE TABLE releases (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL REFERENCES projects(key),
  version TEXT NOT NULL,
  published_at TEXT,
  prerelease INTEGER NOT NULL,
  url TEXT NOT NULL,
  notes TEXT,
  UNIQUE (project_key, version)
);
CREATE TABLE watches (
  agent_id TEXT NOT NULL REFERENCES agents(id),
  project_key TEXT NOT NULL REFERENCES projects(key),
  current_version TEXT,
  include_prereleases INTEGER NOT NULL,
  version_prefix TEXT NOT NULL,
  start_seq INTEGER NOT NULL,
  PRIMARY KEY (agent_id, project_key)
);
CREATE INDEX watches_by_project ON watches (project_key);
CREATE TABLE webhooks (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  cursor INTEGER NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  UNIQUE (agent_id, url)
);
