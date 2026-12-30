# ade-metrics

The collector for ade's anonymous usage numbers. A small Node server on Fly.io stores two kinds of report in a SQLite
file, and nothing else:

- `POST https://ade-metrics.fly.dev/v1/day`: ade's day (ade-cli story A57; this repo's story A57b). ade sends only
  after its user says yes, once a day; `ade metrics show` prints what it sends.
- `POST https://ade-metrics.fly.dev/v1/ping`: one day of counts from ADE Terminal, ADE Computer or ADE Brain. The
  contract, including the consent rules each product follows, is
  [.ade/context/collector-ping.md](.ade/context/collector-ping.md).

## What is stored

Four tables (`migrations/`, applied when the server starts). These are all the tables and columns there
are. Which migrations have run is one number in the file's header (`PRAGMA user_version`).

`install_day`: one row per install and day.

| Column | What it holds |
|---|---|
| `install` | A random install ID, 32 hex, made by ade on a yes |
| `day` | The UTC day the numbers are for, `YYYY-MM-DD` |
| `ade` | ade's version, such as `0.2.22` |
| `os` | `macos` or `linux` |
| `hubs` | How many hubs the install has |

`usage_day`: one row per install, day, hub and model.

| Column | What it holds |
|---|---|
| `install` | As above |
| `day` | As above |
| `hub` | A hub ID, 16 hex: a keyed hash of the hub's path; the key stays on the user's machine |
| `model` | The Claude model, such as `claude-opus-5-5`, or `other` |
| `input` | Input tokens |
| `output` | Output tokens |
| `cache_write` | Tokens written to the prompt cache |
| `cache_read` | Tokens read from the prompt cache |

`ping_day`: one row per install, day and product.

| Column | What it holds |
|---|---|
| `install` | A random ID, 32 hex, one per product, so products cannot be linked by it |
| `day` | The UTC day the report is for, `YYYY-MM-DD` |
| `app` | `terminal`, `computer` or `brain` |
| `version` | The product's version, such as `0.3.1` |
| `os` | `macos`, `linux` or `windows` |
| `os_version` | The system's version, `N` or `N.N` |
| `arch` | `x86_64`, `arm64` or `other` |

`ping_count`: one row per count in a report. A count the product did not send has no row (it is not a 0).

| Column | What it holds |
|---|---|
| `install`, `day`, `app` | As above |
| `metric` | One of the app's listed keys, such as `launches` |
| `n` | A whole number from 0 to 1000000 |

**No IP address is kept.** The collector reads only the request's method, URL and body: no header and not the
connection's address. It writes no request log; its only output is one line when it starts, and an error if it cannot.
The schema has no column for an address, and the time of the request is not stored either:
the collector reads its clock only to refuse days outside a window and to limit how much it stores in a day. Fly's network sees each
request's address, as any host's does (Fly passes it to the server in a header, which is never read). What Fly itself
records about requests, and for how long, is Fly's policy, not something this repo controls.

## What is accepted

- `POST /v1/day` and `POST /v1/ping` only. Anything else: 404.
- A body of at most 65536 bytes. Past that: 413. A day of 200 usage entries, the most there can be, fits.
- Exactly the v1 keys, with valid values. Anything else refuses the whole body with 400, and nothing is written:
  nothing is trimmed.
  - `v` is 1; `install` is 32 lowercase hex; `ade` is a version such as `0.2.22`; `day` is a real date, `YYYY-MM-DD`;
    `hubs` is a whole number from 0 to 1000; `usage` is a list of at most 200 entries, and may be empty.
  - `day` is from 10 days back to 1 day ahead of the collector's UTC date, on both endpoints.
  - `os` is one of a short allow-list: `macos` or `linux`, the values ade sends. Any other value is refused.
  - Each usage entry: `hub` is 16 lowercase hex; `model` is `claude-` and 1 to 40 of `a-z`, `0-9`, `.` and `-`, or
    `other`; the four counts are whole numbers from 0 to 10^12. A hub and model pair comes once.
- `/v1/ping` takes exactly the keys `v`, `install`, `app`, `version`, `os`, `os_version`, `arch`, `day` and `counts`,
  and in `counts` only the keys listed for that `app`, else 400. The body limit, timeouts and 503 are the same.
- 204: stored. Sending the same install and day again (for a ping: the same install, day and app) replaces it: its
  rows are deleted and written again, in one transaction.
- 503: nothing was stored, and the day can be sent again. This is also the answer once the database reaches 400 MiB.
- A request not received within 10 seconds is dropped. Fly sends the machine at most 500 requests at once (`fly.toml`).
- There is no rate limit by address: that would mean reading addresses. See the runbook, "Limits".

## Deploy, undo and backups

The owner's steps, in [docs/runbook.md](docs/runbook.md). Nothing here deploys by itself.

## Reading the numbers

On the machine (`fly ssh console`), run `node /app/scripts/query.js "<query>"`. It opens the database read-only.

Daily installs:

```sql
SELECT day, COUNT(*) AS installs, SUM(hubs) AS hubs
FROM install_day
GROUP BY day
ORDER BY day;
```

Tokens per model per day:

```sql
SELECT day, model, SUM(input) AS input, SUM(output) AS output,
       SUM(cache_write) AS cache_write, SUM(cache_read) AS cache_read
FROM usage_day
GROUP BY day, model
ORDER BY day, model;
```

Daily installs per product:

```sql
SELECT day, app, COUNT(*) AS installs
FROM ping_day
GROUP BY day, app
ORDER BY day, app;
```

The counts, and how many installs sent each:

```sql
SELECT day, app, metric, SUM(n) AS total, COUNT(*) AS installs
FROM ping_count
GROUP BY day, app, metric
ORDER BY day, app, metric;
```

## Tests

`npm test`, on Node 24. There is nothing to install: the repo has no dependencies. The handler's tests give it a fake
`env.DB`; the others run the real server and `env.DB` (`src/db.js`) over temporary SQLite files. CI also builds the
image and takes one day through it.

To run it here: `DB_PATH=./local.db npm start`.
