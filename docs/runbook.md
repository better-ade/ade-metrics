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

Step 5 is optional and not done: ade (0.2.26 and later) sends to `https://ade-metrics.fly.dev/v1/day`, so installs that said yes
are already sending. ade 0.2.25 sends to `metrics.ade.ardata.tech`, so it reaches the collector only once step 5 is done.

## Check

```sh
sed -n '/```json/,/```$/p' .ade/context/collector-v1.md | sed '1d;$d' | sed "s/2026-12-07/$(date -u +%F)/" \
  | curl -s -o /dev/null -w '%{http_code}\n' --data-binary @- https://ade-metrics.fly.dev/v1/day   # 204
curl -s -o /dev/null -w '%{http_code}\n' https://ade-metrics.fly.dev/v1/day                      # 404 (a GET)
fly ssh console -C 'node /app/scripts/query.js "SELECT day, COUNT(*) AS n FROM install_day GROUP BY day"'
fly logs --no-tail   # the start line; nothing about any request from the collector itself
```

The sample day has an all-zero `install`, so it is easy to leave out of a count. It is sent with today's date, because
the collector refuses days outside its window (see "Limits").

The same for `/v1/ping`, with the sample in `.ade/context/collector-ping.md`:

```sh
sed -n '/```json/,/```$/p' .ade/context/collector-ping.md | sed '1d;$d' | sed "s/2026-12-07/$(date -u +%F)/" \
  | curl -s -o /dev/null -w '%{http_code}\n' --data-binary @- https://ade-metrics.fly.dev/v1/ping   # 204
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

### Restore from a copied backup

This replaces everything in the live database: reports that came in after the backup are lost, and ade does not resend
them. To take out made-up rows, delete them instead (below).

1. Take a new backup and copy it out (above), so this can be undone. Then `fly ssh console -C 'rm -f /data/backup.db'`.
2. Put the old copy on the volume, check it, then restore it:

```sh
fly ssh sftp put ./ade-metrics-backup.db /data/restore.db
fly ssh console -C 'node /app/scripts/restore.js /data/restore.db'         # only checks and counts
fly ssh console -C 'node /app/scripts/restore.js /data/restore.db --yes'
fly ssh console -C 'rm /data/restore.db'
```

3. `fly apps restart ade-metrics`: otherwise the restored data can count as today's growth, and new reports get a 503
   until the next UTC day. Then run "Check".

The collector keeps running until step 3. A damaged file, one with another schema or one from a newer release is refused;
a backup from an older schema is brought up to date first. It waits up to 30 seconds for its
turn while reports come in; if it says the database is busy, nothing was changed, so run it again. Next to the live
database, the volume needs free space of about twice the backup's size, for the copy and SQLite's log. If it runs out,
the live data stays as it was. On the 1 GB volume, a backup and a live database near the 400 MiB cap do not fit
together: use a snapshot (below).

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
4. Count, then delete: one day, a range of days (both ends included) or one install. It covers days and pings (each product has its own install
   ID):

```sh
fly ssh console -C 'node /app/scripts/delete.js day 2026-12-01'            # only counts
fly ssh console -C 'node /app/scripts/delete.js day 2026-12-01 --yes'
fly ssh console -C 'node /app/scripts/delete.js days 2026-12-01 2026-12-09 --yes'
fly ssh console -C 'node /app/scripts/delete.js install <32 hex> --yes'
```

`day` and `days` delete every install's numbers and pings for those days, real ones too: an install does not resend a day already
answered 204. The collector keeps running. The file does not shrink, but the freed space takes new days again, also on a day that had reached its
growth limit. There is no undo
but the backup.

## Limits

What bounds abuse: bodies of at most 65536 bytes, 200 entries, a 10 second request timeout, 500 requests at once
(`fly.toml`), and:

- **A day window.** A report's `day` is from 10 days back to 1 day ahead of the collector's UTC date, else 400. Made-up
  rows from one flood are therefore on at most 12 days, plus one for each day it goes on, and `delete.js days` takes
  them out.
- **A daily growth limit.** The data grows by at most 20 MiB in a UTC day. Past it, a report that needs new space is a
  503 until the next UTC day; a resend, and a report that fits in space already there, are still taken. A restart starts
  the count again, because it is kept in memory only.
- **A 400 MiB database.** A flood needs about 20 days to fill it. After that, new reports are a 503 until rows are deleted.

Anyone can post made-up installs, to either endpoint, because they have no key, as ade is public. Both share the one
database, so a flood of one stops the other. There is no rate limit by address, because the collector never reads the
address. So a flood can still block real reports for the rest of a UTC day. ade tries again for 7 days; reports older
than that are lost if the flood goes on. A flood can also keep the one machine too busy for real senders. To spot one,
watch the daily install count for a jump (`install_day` and `ping_day`); to remove its rows, see above. The machine has
512 MB of memory; a local container with that limit peaked at 61 MB under a 15 second flood of large reports over 50
connections (2026-12-30). The 500 connections `fly.toml` allows were not tested.

One machine and one volume: a deploy, a machine restart or a host failure stops the collector for a while. ade keeps
the days it could not send and tries again the next day, for at most the last 7 days.
