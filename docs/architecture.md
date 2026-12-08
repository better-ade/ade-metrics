# ade-metrics: architecture

One Cloudflare Worker and one D1 database. ade (ade-cli, story A57) sends one install's day, its v1 JSON, to
`POST /v1/day`, after its user said yes. The Worker checks the body against the v1 allow-list and stores it in two
tables. Nothing else is served or stored: no IP address, no header and no request time.

- `src/index.js`: the Worker (`fetch`): method, path, body size, then one D1 batch per day.
- `src/v1.js`: the v1 check; any key or value outside v1 refuses the whole body.
- `migrations/0001_init.sql`: the D1 schema, `install_day` and `usage_day`.
- `wrangler.toml`: `workers_dev = true`, no routes, logs off. The owner fills in `database_id`.
- `test/`: `node --test`. `env.DB` is a fake that records `prepare`, `bind` and `batch` and runs each batch on Node's
  built-in SQLite (`node:sqlite`, Node 24), loaded with the real migration.
- `.ade/context/collector-v1.md`: the contract ade-cli sends to.

Plain JS with no dependencies. `wrangler` is the owner's tool, not part of the repo, and only the owner deploys
(README.md, Deploy).

## Verification command

```
npm test
```

Green means every test in `test/` passes and the command exits 0, on Node 24. CI runs it on ubuntu-latest
(`.github/workflows/ci.yml`). Changing it needs the owner's approval.
