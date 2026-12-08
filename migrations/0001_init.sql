-- ade-metrics (story A57b): only the fields of ade's v1 day. Nothing about the request is kept.

-- One row per install and day.
CREATE TABLE install_day (
  install TEXT NOT NULL,      -- a random install ID, 32 hex
  day TEXT NOT NULL,          -- the UTC day, YYYY-MM-DD
  ade TEXT NOT NULL,          -- ade's version
  os TEXT NOT NULL,           -- macos or linux
  hubs INTEGER NOT NULL,      -- how many hubs the install has
  PRIMARY KEY (install, day)
) WITHOUT ROWID;

-- One row per install, day, hub and model.
CREATE TABLE usage_day (
  install TEXT NOT NULL,
  day TEXT NOT NULL,
  hub TEXT NOT NULL,          -- a keyed hash of the hub's path, 16 hex; the key stays on the machine
  model TEXT NOT NULL,        -- claude-... or other
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  PRIMARY KEY (install, day, hub, model)
) WITHOUT ROWID;
