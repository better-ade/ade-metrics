# ade-metrics: architecture

One Node 24 process on one Fly.io machine, with a SQLite file on a Fly volume. ade (ade-cli, story A57) sends one
install's day, its v1 JSON, to `POST /v1/day`, after its user said yes. The handler checks the body against the v1
allow-list and stores it in two tables. ADE Terminal, Computer and Brain send one day of counts to `POST /v1/ping`, stored
in two more. Nothing else is served or stored: no IP address, no header and no request time.

- `src/index.js`: the handler, `fetch(request, env)`: method, path, body size, then one batch per report.
- `src/v1.js`: the v1 check; any key or value outside v1 refuses the whole body.
- `src/ping.js`: the same for `/v1/ping`, with each product's list of count keys.
- `src/db.js`: `env.DB` (`prepare`, `bind`, `batch`) over `node:sqlite`; applies the migrations; caps the file's size and
  how much it grows in a UTC day.
- `src/http.js`: Node's HTTP server in front of the handler: method, URL and body only; timeouts; no logs.
- `src/server.js`: the process: hand the volume to the `node` user, open the database, listen, stop cleanly.
- `scripts/`: read-only queries, a backup copy, restoring one, and deleting made-up rows, run on the machine.
- `migrations/`: the schema, `install_day` and `usage_day` (0001), `ping_day` and `ping_count` (0002).
- `Dockerfile`, `fly.toml`: one `shared-cpu-1x` machine, 512 MB (load-tested locally at 50 connections: `docs/runbook.md`, Limits), never stopped, volume at `/data`.
- `test/`: `node --test`.
- `.ade/context/collector-v1.md`: the contract ade-cli sends to. `collector-ping.md`: the contract the other products send to.

The handler was written for a Cloudflare Worker and D1, and was never deployed there. It kept its interface, so `db.js`
and `http.js` stand in for the two things the platform gave it. One volume belongs to one machine: a second machine
would have its own database, so it stays at one. Moving past that means a database server (such as Postgres).

Plain JS with no dependencies. `fly` is the owner's tool, not part of the repo, and only the owner deploys
(`docs/runbook.md`).

## Verification command

```
npm test
```

Green means every test in `test/` passes and the command exits 0, on Node 24. CI runs it on ubuntu-latest
(`.github/workflows/ci.yml`). Changing it needs the owner's approval.
