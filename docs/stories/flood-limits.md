# A flood can't fill the collector in seconds

Status: **Approved** by the owner on 2026-12-30 (items below, on a local branch, without reading IP addresses).
Follows the-collector-runs-on-fly. Risk: **high**: a public endpoint, and deleting and replacing stored data. Review:
thorough plus one adversarial pass, at most one fix round. Verification: `npm test`, run by the reviewer.

## Goal
Clients already send to the collector (ade 0.2.26). One flood must not stop collection for good, and must be possible
to clean up, while the collector still never reads an address.

## Acceptance criteria (each a test in `test/`)
1. A day more than 10 days back or more than 1 day ahead (UTC) is 400 on both endpoints and never reaches the database;
   the 7 days ade can send are taken (`day_window_is_10_days_back_and_1_ahead`, `ping_refuses_bad_input_whole`).
2. The data grows by at most 20 MiB in a UTC day; past it a report that needs space is 503 and leaves no row, and a
   resend still works; the next UTC day takes reports again (`db_grows_by_a_daily_limit_then_503_until_the_next_day`,
   `db_default_daily_limit_is_a_small_part_of_the_cap`, `db_a_cleanup_of_older_days_does_not_raise_the_limit`).
3. After a cleanup, reports are taken again on the same day (`db_takes_reports_again_after_a_cleanup_on_the_same_day`).
4. `delete.js days <first> <last>` deletes a range, both ends included, in all four tables, only with `--yes`
   (`delete_takes_out_a_range_of_days_both_ends_included`, `delete_refuses_anything_else`).
5. `restore.js` puts a backup back under a running server, brings an older schema up to date, and refuses anything else
   without touching the live data; it waits for a busy server, and gives up cleanly (the `restore_` tests).
6. The runbook's checks use the Fly address and a date inside the window, and it has the restore steps (`readme`).
7. No address or header is read (`never_reads_ip`, unchanged).

## Out of scope
A rate limit by address (it would mean reading the address), a retention rule, DNS, deploying.

## Known limits
A flood can still block real reports for the rest of a UTC day, and loses those older than 7 days if it goes on. The
daily count is in memory, so a restart starts it again.
