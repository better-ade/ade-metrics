-- ade-metrics: only the fields of /v1/ping, one product's day (.ade/context/collector-ping.md).

-- One row per install, day and product.
CREATE TABLE ping_day (
  install TEXT NOT NULL,      -- a random install ID, 32 hex, one per product
  day TEXT NOT NULL,          -- the UTC day, YYYY-MM-DD
  app TEXT NOT NULL,          -- terminal, computer or brain
  version TEXT NOT NULL,      -- the product's version
  os TEXT NOT NULL,           -- macos, linux or windows
  os_version TEXT NOT NULL,   -- N or N.N
  arch TEXT NOT NULL,         -- x86_64, arm64 or other
  PRIMARY KEY (install, day, app)
) WITHOUT ROWID;

-- One row per count the product sent. A count it did not send has no row.
CREATE TABLE ping_count (
  install TEXT NOT NULL,
  day TEXT NOT NULL,
  app TEXT NOT NULL,
  metric TEXT NOT NULL,       -- a key from the app's list (src/ping.js)
  n INTEGER NOT NULL,
  PRIMARY KEY (install, day, app, metric)
) WITHOUT ROWID;
