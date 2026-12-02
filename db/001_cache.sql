CREATE TABLE IF NOT EXISTS comparison_cache (
  cache_key text PRIMARY KEY,
  payload jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS comparison_cache_expiry
  ON comparison_cache (expires_at);
