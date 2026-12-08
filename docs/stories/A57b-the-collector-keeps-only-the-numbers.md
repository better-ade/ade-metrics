# A57b: the collector keeps only the numbers

Status: **Approved** by the owner on 2026-12-08 ("looks good to me"), together with a public repo,
`better-ade/ade-metrics`, and a `workers.dev` address. It is the collector for A57, option A.

Risk: **high**: it is production, and it receives data from other people's machines. Review: the build's thorough
review plus one adversarial pass, on the stronger model, with at most one fix round. Verification: `npm test` in
`ade-metrics` (recorded in its `docs/architecture.md`), run by the reviewer.

## Goal
A Cloudflare Worker takes one install's day (A57's v1 JSON) at `POST /v1/day` and stores it in D1. It stores nothing
else: no IP address, no header and no request time.

## Decisions
- **No dependencies.** The Worker is plain JS. Its tests use `node --test`, with a fake `env.DB`.
- **Refuse rather than trim.** A body with any key outside v1 is refused whole.
- **A resend of a day replaces that day.** The install's rows for that day are deleted and written again, in one
  batch.
- **Logs are off.** wrangler.toml sets `[observability] enabled = false`, and no Logpush is set up.
- **The owner's part (hitl).** These stay with the owner; the builder never deploys:
  - signing in to Cloudflare (`wrangler login`);
  - `wrangler d1 create ade-metrics`;
  - applying the migration;
  - `wrangler deploy`.
- **The URL is `https://ade-metrics.<account>.workers.dev/v1/day`** (the owner's pick: no DNS change).
  - wrangler.toml sets `workers_dev = true` and has no routes.
  - The account's subdomain is known once the owner signs in. It then goes into A57's `METRICS_URL`.

## Acceptance criteria (each a test in `test/`)
1. `accepts_a_day`:
   - a valid v1 body returns 204;
   - it writes one `install_day` row and one `usage_day` row per usage entry.
2. `resend_replaces`: sending the same install and day again leaves only the new rows.
3. `refuses_bad_input`: each of these returns its status, and nothing is written:
   - not POST, or not `/v1/day`: 404;
   - a body over 65536 bytes: 413;
   - not JSON, an unknown key, a wrong type, a `day` that is not `YYYY-MM-DD`, an install that is not 32 hex, a hub
     that is not 16 hex, a model outside `claude-[a-z0-9.-]{1,40}` or "other", a negative count, or more than 200
     usage entries: 400.
   - a count over 10^12: 400.
4. `never_reads_ip`:
   - the source never reads `cf-connecting-ip`, `x-forwarded-for`, `x-real-ip` or `request.cf`;
   - it reads no header at all;
   - the schema has no column for one.
5. `schema_is_the_allow_list`: `migrations/0001_init.sql` creates only `install_day` and `usage_day`, with only the
   v1 fields as columns.
6. `logs_off`: wrangler.toml has `[observability] enabled = false`, `workers_dev = true`, no routes and no
   `logpush`.
7. `readme`: the README lists every stored column, says that no IP address is kept, and gives the deploy steps and a
   query for daily installs and tokens.
8. The verification command passes.

## Out of scope
- A dashboard.
- Deleting one install's rows on `ade metrics off` (a later story).
- Rate limiting beyond Cloudflare's own.
