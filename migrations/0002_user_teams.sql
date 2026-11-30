-- The teams a user may use the cache for. A user with no row here may use
-- every team. Tokens can narrow this further but never widen it.
CREATE TABLE user_teams (
  user_id TEXT PRIMARY KEY,
  -- Comma-separated team names. Never empty.
  teams TEXT NOT NULL
);
