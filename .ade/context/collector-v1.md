# The collector's v1 contract (story A57b)

What ade (ade-cli story A57) sends to, and what the collector keeps. Source: `src/index.js`, `src/v1.js`,
`src/http.js`, `src/db.js`, `migrations/0001_init.sql`.

- Endpoint: `POST https://ade-metrics.fly.dev/v1/day` (Fly.io; `docs/runbook.md`). Any other method or path: 404.
  Plain HTTP is redirected to HTTPS by Fly before it reaches the collector; ade sends over HTTPS only.
- Body: UTF-8 JSON, at most 65536 bytes (413 past it). 200 usage entries of any valid shape fit.
- Keys: exactly `v, install, ade, os, day, hubs, usage`; each usage entry exactly
  `hub, model, input, output, cache_write, cache_read`. An extra or missing key: 400.
- Values, else 400:
  - `v` 1; `install` 32 lowercase hex; `ade` `N.N.N` (1 to 4 digits each); `os` `macos` or `linux`;
    `day` a real date, `YYYY-MM-DD`; `hubs` an integer, 0 to 1000; `usage` an array of at most 200 entries.
    `day` must also be from 10 days back to 1 day ahead of the collector's UTC date.
  - `hub` 16 lowercase hex; `model` `claude-[a-z0-9.-]{1,40}` or `other`; counts integers from 0 to 10^12;
    each hub and model pair at most once. The sender maps any other model name (`<synthetic>`, `…@date`) to
    `other` and sums those counts per hub first. A sender keeps at most 200 entries (the 200 with the most tokens).
- A refused body writes nothing; nothing is trimmed.
- 204: stored. A resend of the same `install` and `day` replaces that day: delete, then insert, in one transaction.
- 503: the database failed, is at its size cap (400 MiB) or has grown by its daily limit (20 MiB in a UTC day), and
  nothing was stored; the day can be sent again.
- A request not received within 10 seconds (its headers within 5) is dropped, with 408 or a closed connection.
  A request that is not HTTP gets Node's own 400 or 431.
- Stored: `install_day(install, day, ade, os, hubs)`, key `(install, day)`;
  `usage_day(install, day, hub, model, input, output, cache_write, cache_read)`, key `(install, day, hub, model)`.
  No IP address, header or time is stored. The collector never reads the address or a header, and writes no request
  log. It reads its own clock, for the day window and the daily limit, and never stores the time.

A sample day (the deploy check in `docs/runbook.md` sends it; its all-zero install is easy to find. Its `day` is
fixed here; the check sends it with today's date):

```json
{"v": 1, "install": "00000000000000000000000000000000", "ade": "0.2.22", "os": "macos", "day": "2026-12-07", "hubs": 1,
 "usage": [{"hub": "0000000000000000", "model": "claude-opus-5-5", "input": 120345, "output": 45012,
            "cache_write": 300120, "cache_read": 4501234}]}
```
