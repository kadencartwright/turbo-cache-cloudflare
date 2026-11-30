-- The teams this cache serves. A cache request must name one of them, and
-- only these names can be assigned to users or tokens.
CREATE TABLE teams (
  name TEXT PRIMARY KEY,
  description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  created_by TEXT
);
