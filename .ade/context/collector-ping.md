# The collector's ping contract

What ADE Terminal, ADE Computer and ADE Brain send to, and what the collector keeps. Approved by the owner on
2026-12-26. Collector source: `src/index.js`, `src/ping.js`, `migrations/0002_ping.sql`. ade-cli is not part of it: it
keeps sending `/v1/day` (`collector-v1.md`).

## Request

- Endpoint: `POST https://ade-metrics.fly.dev/v1/ping`. Any other method or path: 404.
- Body: UTF-8 JSON, at most 65536 bytes (413 past it).
- Keys: exactly `v, install, app, version, os, os_version, arch, day, counts`, all required. Else 400.
- Values, else 400:
  - `v` 1; `install` 32 lowercase hex, random, one per product; `app` `terminal`, `computer` or `brain`;
    `version` `N.N.N` (1 to 4 digits each, no suffix); `os` `macos`, `linux` or `windows`;
    `os_version` `N` or `N.N` (1 to 4 digits each); `arch` `x86_64`, `arm64` or `other`; `day` a real date, `YYYY-MM-DD`.
    `day` must also be from 10 days back to 1 day ahead of the collector's UTC date.
  - `counts` an object, may be `{}`; each value a whole number from 0 to 1000000; each key listed for the `app`:

| `app` | Keys `counts` may have |
|---|---|
| `terminal` | `launches`, `active_minutes`, `terminals_opened`, `splits`, `files_opened`, `agent_sessions` |
| `computer` | `computers_created`, `computers_started`, `computers_running`, `opens`, `shells`, `stops` |
| `brain` | `hubs`, `project_folders`, `ops_folders`, `focus_sessions`, `agent_runs`, `tickets` |

- A refused body writes nothing; nothing is trimmed. A new key or value needs a collector release first: until then the
  whole report is refused.
- 204: stored. A resend of the same `install`, `day` and `app` replaces that report, in one transaction.
- 503: nothing was stored (database failed, at its 400 MiB cap, or grown by its daily limit of 20 MiB); the report can be sent again.
- Stored: `ping_day(install, day, app, version, os, os_version, arch)` and `ping_count(install, day, app, metric, n)`.
  No IP address, header or request time.

## Rules for the sender (the collector cannot check these)

- Off until a yes in that product; the ade-cli yes does not cover it. Enter, no terminal or an agent session: no.
- `DO_NOT_TRACK` and `ADE_METRICS=off` always win.
- One report per install and complete UTC day, at most 7 days back, at most once a day. Nothing from before the yes.
  Failures are silent and never block.
- A client sends only the keys it can measure honestly; a key it cannot is left out, not sent as 0.
- The question lists every kind of thing sent; `show` prints the exact next report.
- Never sent: names, paths, prompts, code, commands, file or repo names, URLs, keys.

## Sample

The deploy check in `docs/runbook.md` sends it; its all-zero install is easy to find.
Its `day` is fixed here; the check sends it with today's date.

```json
{"v": 1, "install": "00000000000000000000000000000000", "app": "terminal", "version": "0.1.0", "os": "macos",
 "os_version": "15.6", "arch": "arm64", "day": "2026-12-07", "counts": {"launches": 1, "active_minutes": 12}}
```
