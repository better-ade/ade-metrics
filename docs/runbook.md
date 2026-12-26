# Runbook: deploy, check, undo, back up

These are the owner's steps, run from a checkout of `main`, with `fly` signed in (`fly auth login`). Nothing in this
repo runs them. The app name `ade-metrics` is shared by all of Fly: if it is taken, pick another and change `app` in
`fly.toml` and the name below.

## Deploy, the first time

1. `fly apps create ade-metrics`
2. `fly volumes create ade_metrics_data --app ade-metrics --region iad --size 1 --snapshot-retention 14`
   One volume, so fly warns that it lives on a single host. That is accepted here: see "Limits".
3. `fly deploy --ha=false` (one machine; without `--ha=false` fly tries for two, and there is one volume).
4. `fly ips list`; if there are no addresses, `fly ips allocate-v4 --shared` and `fly ips allocate-v6`.
5. `fly certs add metrics.ade.ardata.tech`. It prints the DNS records to create. Create them at the DNS host of
   `ardata.tech`, then `fly certs check metrics.ade.ardata.tech` until the certificate is issued.

ade already sends to `https://metrics.ade.ardata.tech/v1/day`, so once the name resolves, installs that said yes and
run a version with metrics start sending. There is nothing to change in ade.

## Check

```sh
sed -n '/```json/,/```$/p' .ade/context/collector-v1.md | sed '1d;$d' \
  | curl -s -o /dev/null -w '%{http_code}\n' --data-binary @- https://metrics.ade.ardata.tech/v1/day   # 204
curl -s -o /dev/null -w '%{http_code}\n' https://metrics.ade.ardata.tech/v1/day                      # 404 (a GET)
fly ssh console -C 'node /app/scripts/query.js "SELECT day, COUNT(*) AS n FROM install_day GROUP BY day"'
fly logs --no-tail   # the start line; nothing about any request from the collector itself
```

The sample day has an all-zero `install`, so it is easy to leave out of a count.

The same for `/v1/ping`, with the sample in `.ade/context/collector-ping.md`:

```sh
sed -n '/```json/,/```$/p' .ade/context/collector-ping.md | sed '1d;$d' \
  | curl -s -o /dev/null -w '%{http_code}\n' --data-binary @- https://metrics.ade.ardata.tech/v1/ping   # 204
fly ssh console -C 'node /app/scripts/query.js "SELECT day, app, COUNT(*) AS n FROM ping_day GROUP BY day, app"'
```

A release that adds a migration applies it when it starts: take a backup (below) before deploying it.

## Undo

| What | How |
|---|---|
| A bad release | `fly releases --image`, then `fly deploy --image <the earlier image> --ha=false`. The database is not touched; a migration already applied stays applied. |
| Stop collecting | `fly scale count 0`. The volume and its data stay. ade's send fails silently and it retries from the same day, at most the last 7. `fly deploy --ha=false` starts it again: with no machine left, `fly scale count` has none to copy. |
| Remove everything | Take a backup (below), then `fly apps destroy ade-metrics`. This deletes the volume and can't be undone. Remove the DNS records too, so the name does not point at addresses that are no longer ours. |

## Backups

Fly snapshots the volume once a day; `fly.toml` and step 2 keep 14 days. So up to a day of numbers can be lost, and
ade does not resend a day the collector has answered 204. Snapshots stay inside Fly, so also copy the database out
from time to time, and before any change to the schema:

```sh
fly ssh console -C 'node /app/scripts/backup.js /data/backup.db'
fly ssh sftp get /data/backup.db ./ade-metrics-backup.db
fly ssh console -C 'rm /data/backup.db'
```

`sftp get` never overwrites a local file. Keep the copy somewhere private and delete old ones.

### Restore from a snapshot

1. `fly volumes list`, then `fly volumes snapshots list <volume id>`.
2. `fly scale count 0`
3. `fly volumes create ade_metrics_data --app ade-metrics --region iad --size 1 --snapshot-id <snapshot id>`
4. `fly volumes destroy <the old volume id>`, so the new machine can't pick the old one. Skip this step, and stop
   here to ask, if the old volume may hold anything you still need.
5. `fly deploy --ha=false`, then run "Check".

## Delete made-up rows

Restoring a snapshot also loses the real days since it was taken, so delete the rows instead.

1. Take a backup and copy it out (above).
2. Free the space a leftover copy holds: `fly ssh console -C 'rm -f /data/backup.db'`
3. Find the rows: `fly ssh console -C 'node /app/scripts/query.js "SELECT day, COUNT(*) AS n FROM install_day GROUP BY day"'`
4. Count, then delete, one day or one install at a time. It covers days and pings (each product has its own install
   ID):

```sh
fly ssh console -C 'node /app/scripts/delete.js day 2026-12-01'            # only counts
fly ssh console -C 'node /app/scripts/delete.js day 2026-12-01 --yes'
fly ssh console -C 'node /app/scripts/delete.js install <32 hex> --yes'
```

`day` deletes every install's numbers and pings for that day, real ones too: an install does not resend a day already
answered 204. The collector keeps running. The file does not shrink, but the freed space takes new days again. There is no undo
but the backup.

## Limits

What bounds abuse: bodies of at most 65536 bytes, 200 entries, a 10 second request timeout, 500 requests at once
(`fly.toml`) and a 400 MiB database. Anyone can post made-up installs, to either endpoint, because they have no key, as ade is
public. Both share the one database, so a flood of one stops the other. There is no rate limit by address. A flood can therefore fill the database to its cap, after which every new
day is a 503 until rows are removed, or keep the one machine too busy for real senders. To spot it, watch the daily
install count for a jump (`install_day` and `ping_day`). To remove made-up rows, see below. The machine has 512 MB of memory;
how much a flood takes in the container is not tested.

One machine and one volume: a deploy, a machine restart or a host failure stops the collector for a while. ade keeps
the days it could not send and tries again the next day, for at most the last 7 days.
