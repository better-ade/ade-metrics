# The collector's v1 contract (story A57b)

What ade (ade-cli story A57) sends to, and what the collector keeps. Source: `src/index.js`, `src/v1.js`,
`migrations/0001_init.sql`.

- Endpoint: `POST https://ade-metrics.<account>.workers.dev/v1/day`. Any other method or path: 404.
- Body: UTF-8 JSON, at most 8192 bytes (413 past it). About 60 usage entries fill it.
- Keys: exactly `v, install, ade, os, day, hubs, usage`; each usage entry exactly
  `hub, model, input, output, cache_write, cache_read`. An extra or missing key: 400.
- Values, else 400:
  - `v` 1; `install` 32 lowercase hex; `ade` `N.N.N` (1 to 4 digits each); `os` `macos` or `linux`;
    `day` a real date, `YYYY-MM-DD`; `hubs` an integer, 0 to 1000; `usage` an array of at most 200 entries.
  - `hub` 16 lowercase hex; `model` `claude-[a-z0-9.-]{1,40}` or `other`; counts integers from 0 to 2^53 - 1;
    each hub and model pair at most once.
- A refused body writes nothing; nothing is trimmed.
- 204: stored. A resend of the same `install` and `day` replaces that day: delete, then insert, in one D1 batch.
- Stored: `install_day(install, day, ade, os, hubs)`, key `(install, day)`;
  `usage_day(install, day, hub, model, input, output, cache_write, cache_read)`, key `(install, day, hub, model)`.
  No IP address, header or time.
