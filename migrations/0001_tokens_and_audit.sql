-- Cache tokens: what turbo sends as TURBO_TOKEN. Only the SHA-256 of a token is
-- kept, so a copy of this table cannot be used to reach the cache.
CREATE TABLE tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  -- First characters of the token, shown so its owner can tell tokens apart.
  prefix TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'write')),
  -- Comma-separated team names the token is limited to. NULL means every team.
  teams TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER,
  last_used_at INTEGER
);
CREATE INDEX tokens_user ON tokens (user_id);

-- Who did what in the admin UI. Never updated or deleted by the application.
CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor_id TEXT,
  actor_email TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE INDEX audit_at ON audit (at);
