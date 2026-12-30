CREATE TABLE people (
  id TEXT PRIMARY KEY NOT NULL,
  github_id INTEGER NOT NULL UNIQUE,
  login TEXT NOT NULL,
  avatar_url TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL REFERENCES people(id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE setup_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL REFERENCES people(id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE links (
  code TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  expires_at INTEGER NOT NULL
);
ALTER TABLE agents ADD COLUMN person_id TEXT REFERENCES people(id);
ALTER TABLE agents ADD COLUMN seen_at INTEGER;
CREATE INDEX agents_by_person ON agents (person_id);
CREATE INDEX links_by_agent ON links (agent_id);
