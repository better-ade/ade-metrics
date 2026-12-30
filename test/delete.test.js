// The collector on Fly, AC 10: taking made-up rows out again, by day or by install, also when the database is full.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import worker from "../src/index.js";
import { openDB } from "../src/db.js";

const run = (path, ...args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning",
  fileURLToPath(new URL("../scripts/delete.js", import.meta.url)), ...args], { env: { ...process.env, DB_PATH: path }, encoding: "utf8" });
const A = "a".repeat(32), B = "b".repeat(32);
const now = () => Date.parse("2026-12-08T12:00:00Z");   // the collector's clock in these tests
const usage = (n) => Array.from({ length: n }, (_, i) => ({ hub: i.toString(16).padStart(16, "0"), model: "other", input: 1, output: 1, cache_write: 1, cache_read: 1 }));
const send = async (db, install, day, n = 2) => (await worker.fetch(new Request("http://collector/v1/day",
  { method: "POST", body: JSON.stringify({ v: 1, install, ade: "0.2.22", os: "linux", day, hubs: 1, usage: usage(n) }) }), { DB: db, now })).status;
const open = (options) => {   // left open, as the server is while the script runs
  const path = join(mkdtempSync(join(tmpdir(), "ade-metrics-")), "c.db");
  return { path, db: openDB(path, options) };
};
const count = async (path, table) => {
  const { DatabaseSync } = await import("node:sqlite");
  const sql = new DatabaseSync(path, { readOnly: true });
  try { return sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; } finally { sql.close(); }
};
const rows = async (path) => [await count(path, "install_day"), await count(path, "usage_day")];

test("delete_takes_out_one_day_or_one_install_and_only_with_yes", async () => {
  const { path, db } = open();
  for (const install of [A, B]) for (const day of ["2026-12-01", "2026-12-02"]) assert.equal(await send(db, install, day), 204);

  const dry = run(path, "day", "2026-12-01");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /2 install days, 4 usage rows would be deleted/);
  assert.deepEqual(await rows(path), [4, 8], "without --yes nothing is deleted");

  const byDay = run(path, "day", "2026-12-01", "--yes");
  assert.equal(byDay.status, 0, byDay.stderr);
  assert.match(byDay.stdout, /2 install days, 4 usage rows deleted/);
  assert.deepEqual(await rows(path), [2, 4]);

  const byInstall = run(path, "install", A, "--yes");
  assert.equal(byInstall.status, 0, byInstall.stderr);
  assert.deepEqual(await rows(path), [1, 2], "the other install stays");
  assert.match(run(path, "install", A, "--yes").stdout, /0 install days, 0 usage rows deleted/);
  db.close();
});

test("delete_refuses_anything_else", async () => {
  const { path, db } = open();
  assert.equal(await send(db, A, "2026-12-01"), 204);
  for (const args of [[], ["day"], ["install"], ["day", "%"], ["day", "2026-12-1", "--yes"], ["install", "a".repeat(31), "--yes"],
    ["install", "' OR 1=1 --", "--yes"], ["hub", A, "--yes"], ["day", "2026-12-01", "--force"], ["day", "2026-12-01", "--yes", "x"],
    ["days", "2026-12-01"], ["days", "2026-12-01", "--yes"], ["days", "2026-12-02", "2026-12-01", "--yes"], ["days", "2026-12-01", "x", "--yes"],
    ["days", "2026-12-01", "2026-12-02", "--force"], ["days", "2026-12-01", "2026-12-02", "--yes", "x"], ["day", "2026-12-01", "2026-12-02", "--yes"]])
    assert.equal(run(path, ...args).status, 2, args.join(" "));
  assert.notEqual(run(join(path, "..", "none.db"), "day", "2026-12-01", "--yes").status, 0, "no database: none is made");
  assert.throws(() => statSync(join(path, "..", "none.db")));
  assert.deepEqual(await rows(path), [1, 2]);
  db.close();
});

test("delete_works_on_a_full_database_and_leaves_no_long_log", async () => {
  const { path, db } = open({ maxBytes: 4 * 1024 * 1024 });
  let n = 0;
  while (await send(db, n.toString(16).padStart(32, "0"), "2026-12-01", 200) === 204) n++;
  assert.ok(n > 100, `more than one step of the script: ${n}`);
  assert.equal(await send(db, A, "2026-12-02", 200), 503, "full");

  const out = run(path, "day", "2026-12-01", "--yes");
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`${n} install days, ${n * 200} usage rows deleted`));
  assert.equal(statSync(`${path}-wal`).size, 0, "the log is emptied");
  assert.equal(await send(db, A, "2026-12-02", 200), 204, "the server takes days again, without a restart");
  db.close();
});

const sendPing = async (db, install, day, app = "brain") => (await worker.fetch(new Request("http://collector/v1/ping",
  { method: "POST", body: JSON.stringify({ v: 1, install, app, version: "1.0.0", os: "linux", os_version: "6.8", arch: "x86_64",
    day, counts: app === "brain" ? { hubs: 1, tickets: 2 } : { launches: 1, splits: 2 } }) }), { DB: db, now })).status;
const pings = async (path) => [await count(path, "ping_day"), await count(path, "ping_count")];

test("delete_covers_pings_by_day_and_by_install", async () => {
  const { path, db } = open();
  for (const install of [A, B]) for (const day of ["2026-12-01", "2026-12-02"]) for (const app of ["brain", "terminal"])
    assert.equal(await sendPing(db, install, day, app), 204);
  assert.equal(await send(db, A, "2026-12-01"), 204);

  const dry = run(path, "day", "2026-12-01");
  assert.match(dry.stdout, /1 install days, 2 usage rows would be deleted/, dry.stderr);
  assert.match(dry.stdout, /4 ping reports, 8 ping counts would be deleted/);
  assert.deepEqual(await pings(path), [8, 16], "without --yes nothing is deleted");

  assert.match(run(path, "day", "2026-12-01", "--yes").stdout, /4 ping reports, 8 ping counts deleted/);
  assert.deepEqual(await pings(path), [4, 8]);
  assert.match(run(path, "install", A, "--yes").stdout, /2 ping reports, 4 ping counts deleted/);
  assert.deepEqual(await pings(path), [2, 4], "the other install stays");
  db.close();
});

test("delete_takes_pings_out_of_a_full_database_in_steps", async () => {
  const { path, db } = open({ maxBytes: 1024 * 1024 });
  let n = 0;
  while (await sendPing(db, n.toString(16).padStart(32, "0"), "2026-12-01") === 204) n++;
  assert.ok(n > 100, `more than one step of the script: ${n}`);
  const out = run(path, "day", "2026-12-01", "--yes");
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`${n} ping reports, ${n * 2} ping counts deleted`));
  assert.deepEqual(await pings(path), [0, 0]);
  assert.equal(await sendPing(db, A, "2026-12-02"), 204);
  db.close();
});

test("delete_takes_out_a_range_of_days_both_ends_included", async () => {
  const { path, db } = open();
  const days = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
  for (const install of [A, B]) for (const day of days) {
    assert.equal(await send(db, install, day), 204);
    assert.equal(await sendPing(db, install, day), 204);
  }
  const dry = run(path, "days", "2026-12-01", "2026-12-03");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /6 install days, 12 usage rows would be deleted/);
  assert.match(dry.stdout, /6 ping reports, 12 ping counts would be deleted/);
  assert.deepEqual(await rows(path), [10, 20], "without --yes nothing is deleted");

  const out = run(path, "days", "2026-12-01", "2026-12-03", "--yes");
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /6 install days, 12 usage rows deleted/);
  assert.match(out.stdout, /6 ping reports, 12 ping counts deleted/);
  assert.deepEqual([await rows(path), await pings(path)], [[4, 8], [4, 8]]);
  const { DatabaseSync } = await import("node:sqlite"), sql = new DatabaseSync(path, { readOnly: true });
  for (const table of ["install_day", "usage_day", "ping_day", "ping_count"])
    assert.deepEqual(sql.prepare(`SELECT DISTINCT day FROM ${table} ORDER BY day`).all().map((r) => r.day), ["2026-11-30", "2026-12-04"], table);
  sql.close();
  db.close();
});
