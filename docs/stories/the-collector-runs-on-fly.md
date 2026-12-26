# The collector runs on Fly.io

Status: **Approved** by the owner on 2026-12-25 (build the anonymous collector on Fly, as a draft pull request).
Follows A57b. Risk: **high**: a public endpoint that receives data from other people's machines. Review: thorough plus
one adversarial pass, at most one fix round. Verification: `npm test`, run by the reviewer.

## Goal
The collector of A57b runs on one Fly.io machine with SQLite on a volume, instead of a Cloudflare Worker and D1. The
HTTP contract and what is stored do not change.

## Acceptance criteria (each a test in `test/`)
1. Over real HTTP, a day is 204 and stored; another method or path is 404; a refused body is 400.
2. The schema is applied when the server starts, once; data survives a restart; a failed migration leaves nothing.
3. A batch is all or nothing; a failed or full database is 503 and keeps what it had.
4. A body past 65536 bytes is 413 without reading the rest; slow, broken and abandoned requests are dropped.
5. No request leaves an address in the database or in any output.
6. The process stops cleanly on SIGTERM and SIGINT, and does not start without its data folder.
7. A backup copies a running database and never overwrites; a query cannot write.
8. `fly.toml`, `Dockerfile`, README and runbook describe one small machine and a volume, with deploy and undo steps.
9. The verification command passes.
10. Made-up rows can be deleted by day or by install, also from a full database, and only when asked with `--yes`.

## Out of scope
Accounts, hub backups, a dashboard, rate limiting by address, deploying, DNS.
