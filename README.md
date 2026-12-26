# ade-metrics

The collector for ade's anonymous usage numbers (ade-cli story A57; this repo's story A57b). A small Node server on
Fly.io takes one install's day at `POST https://metrics.ade.ardata.tech/v1/day` and stores it in a SQLite file. It
stores nothing else.

ade sends only after its user says yes, once a day; `ade metrics show` prints what it sends.

## What is stored

Two tables (`migrations/0001_init.sql`, applied when the server starts). These are all the tables and columns there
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

**No IP address is kept.** The collector reads only the request's method, URL and body: no header and not the
connection's address. It writes no request log; its only output is one line when it starts, and an error if it cannot.
The schema has no column for an address, and the time of the request is not stored either. Fly's network sees each
request's address, as any host's does (Fly passes it to the server in a header, which is never read). What Fly itself
records about requests, and for how long, is Fly's policy, not something this repo controls.

## What is accepted

- `POST /v1/day` only. Anything else: 404.
- A body of at most 65536 bytes. Past that: 413. A day of 200 usage entries, the most there can be, fits.
- Exactly the v1 keys, with valid values. Anything else refuses the whole body with 400, and nothing is written:
  nothing is trimmed.
  - `v` is 1; `install` is 32 lowercase hex; `ade` is a version such as `0.2.22`; `day` is a real date, `YYYY-MM-DD`;
    `hubs` is a whole number from 0 to 1000; `usage` is a list of at most 200 entries, and may be empty.
  - `os` is one of a short allow-list: `macos` or `linux`, the values ade sends. Any other value is refused.
  - Each usage entry: `hub` is 16 lowercase hex; `model` is `claude-` and 1 to 40 of `a-z`, `0-9`, `.` and `-`, or
    `other`; the four counts are whole numbers from 0 to 10^12. A hub and model pair comes once.
- 204: stored. Sending the same install and day again replaces that day: its rows are deleted and written again, in
  one transaction.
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

## Tests

`npm test`, on Node 24. There is nothing to install: the repo has no dependencies. The handler's tests give it a fake
`env.DB`; the others run the real server and `env.DB` (`src/db.js`) over temporary SQLite files. CI also builds the
image and takes one day through it.

To run it here: `DB_PATH=./local.db npm start`.
