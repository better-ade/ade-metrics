# ade-metrics

The collector for ade's anonymous usage numbers (ade-cli story A57; this repo's story A57b). A Cloudflare Worker
takes one install's day at `POST /v1/day` and stores it in D1. It stores nothing else.

ade sends only after its user says yes, once a day; `ade metrics show` prints what it sends.

## What is stored

Two tables (`migrations/0001_init.sql`). These are all the columns there are for an install's data. wrangler adds its
own `d1_migrations` table, which holds the migration name and `applied_at` and no data from any install.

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

**No IP address is kept.** The Worker reads only the request's method, URL and body: no header and none of
Cloudflare's details about the request, so it never reads the address. The schema has no column for one, and the
time of the request is not stored either. Logs are off (`[observability] enabled = false` in `wrangler.toml`).
Cloudflare's network sees each request's address, as any host's does; nothing here reads or keeps it.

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
  one D1 batch.

## Deploy (the owner's steps)

These need `wrangler`, Cloudflare's CLI, on the owner's machine. It is not a dependency of this repo.

1. Sign in to Cloudflare: `wrangler login`
2. Make the database: `wrangler d1 create ade-metrics`. Put the `database_id` it prints into `wrangler.toml`, in place
   of the placeholder.
3. Apply the migration: `wrangler d1 migrations apply ade-metrics --remote`
4. Deploy: `wrangler deploy`. It prints the Worker's address, `https://ade-metrics.<account>.workers.dev`. ade's
   `METRICS_URL` (ade-cli story A57) is that address with `/v1/day` after it.
5. Leave Logpush unset for this Worker in the Cloudflare dashboard.
6. Check it: POST the sample day from `.ade/context/collector-v1.md` to the address and expect 204, then run the
   daily-installs query below. Never run `wrangler tail` on it: live logs show each request's headers.

## Reading the numbers

Run a query with `wrangler d1 execute ade-metrics --remote --command "<query>"`.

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

`npm test`, on Node 24. There is nothing to install: the repo has no dependencies. The tests give the Worker a fake
`env.DB` that records each `prepare`, `bind` and `batch` and runs the batch on Node's built-in SQLite, loaded with the
real migration.
