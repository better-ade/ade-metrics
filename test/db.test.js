// The collector on Fly, AC 2, 3 and 6: env.DB over a SQLite file, the schema applied on start, and the size cap.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";
import { openDB, migrate, MAX_DB_BYTES, MAX_DAY_BYTES } from "../src/db.js";

const dir = () => mkdtempSync(join(tmpdir(), "ade-metrics-"));
const INSTALL = "7c1f0b9e4a2d4c6e8f10a3b5c7d9e1f2";
const day = (over = {}) => ({ v: 1, install: INSTALL, ade: "0.2.22", os: "macos", day: "2026-12-07", hubs: 1,
  usage: [{ hub: "a41e09c2b7d35f18", model: "other", input: 1, output: 2, cache_write: 3, cache_read: 4 }], ...over });
const now = () => Date.parse("2026-12-08T12:00:00Z");   // the handler's clock in these tests
const send = (db, d) => worker.fetch(new Request("http://collector/v1/day", { method: "POST", body: JSON.stringify(d) }), { DB: db, now });
const read = (path, query) => { const s = new DatabaseSync(path); try { return s.prepare(query).all().map((r) => ({ ...r })); } finally { s.close(); } };
const INSERT = "INSERT INTO install_day (install, day, ade, os, hubs) VALUES (?, ?, ?, ?, ?)";

test("db_applies_the_schema_once_and_keeps_the_data_over_a_restart", async () => {
  const path = join(dir(), "c.db");
  let db = openDB(path);
  assert.equal((await send(db, day())).status, 204);
  db.close();
  db = openDB(path);   // a second start must not run CREATE TABLE again
  assert.equal((await send(db, day({ day: "2026-12-08" }))).status, 204);
  db.close();
  assert.deepEqual(read(path, "SELECT day FROM install_day ORDER BY day"), [{ day: "2026-12-07" }, { day: "2026-12-08" }]);
  assert.deepEqual(read(path, "SELECT name FROM sqlite_schema ORDER BY name"), [{ name: "install_day" }, { name: "ping_count" }, { name: "ping_day" }, { name: "usage_day" }]);
  assert.deepEqual(read(path, "PRAGMA user_version"), [{ user_version: 2 }]);
  assert.deepEqual(read(path, "PRAGMA journal_mode"), [{ journal_mode: "wal" }]);
});

test("db_bind_makes_a_new_statement_and_batch_is_all_or_nothing", async () => {
  const path = join(dir(), "c.db");
  const db = openDB(path);
  const insert = db.prepare(INSERT);
  const one = insert.bind(INSTALL, "2026-12-01", "0.2.22", "macos", 1);
  const two = insert.bind(INSTALL, "2026-12-02", "0.2.22", "macos", 1);
  await db.batch([one, two]);
  assert.equal(read(path, "SELECT * FROM install_day").length, 2, "bind does not change the statement it came from");

  await assert.rejects(db.batch([insert.bind(INSTALL, "2026-12-03", "0.2.22", "macos", 1), one]), /UNIQUE/);
  assert.equal(read(path, "SELECT * FROM install_day").length, 2, "the first insert of a failed batch is rolled back");
  await db.batch([insert.bind(INSTALL, "2026-12-04", "0.2.22", "macos", 1)]);   // no transaction is left open
  assert.equal(read(path, "SELECT * FROM install_day").length, 3);
  db.close();
});

test("db_a_failed_migration_leaves_nothing_behind", () => {
  const root = dir(), migrations = join(root, "m");
  mkdirSync(migrations);
  writeFileSync(join(migrations, "0001_a.sql"), "CREATE TABLE a (x);");
  writeFileSync(join(migrations, "0002_b.sql"), "CREATE TABLE b (x); CREATE TABLE a (x);");
  const sql = new DatabaseSync(join(root, "c.db"));
  assert.throws(() => migrate(sql, pathToFileURL(migrations + "/")), /already exists/);
  assert.equal(sql.prepare("PRAGMA user_version").get().user_version, 1);
  assert.deepEqual(sql.prepare("SELECT name FROM sqlite_schema").all().map((r) => r.name), ["a"]);
  sql.close();
  rmSync(root, { recursive: true });
});

test("db_a_full_database_is_503_and_keeps_what_it_had", async () => {
  const path = join(dir(), "c.db");
  const db = openDB(path, { maxBytes: 16 * 4096 });
  assert.equal((await send(db, day())).status, 204);
  const usage = Array.from({ length: 200 }, (_, i) => ({ hub: i.toString(16).padStart(16, "0"), model: "claude-" + "a".repeat(40),
    input: 1e12, output: 1e12, cache_write: 1e12, cache_read: 1e12 }));
  const statuses = [];
  for (let i = 10; i < 20; i++) statuses.push((await send(db, day({ install: `${i}`.repeat(16), usage }))).status);
  assert.ok(statuses.includes(503), `the cap is reached: ${statuses}`);
  const stored = statuses.filter((s) => s === 204).length;
  assert.equal(read(path, "SELECT * FROM install_day").length, 1 + stored, "a refused day left no rows");
  assert.equal(read(path, "SELECT * FROM usage_day").length, 1 + 200 * stored);
  assert.equal((await send(db, day({ usage: [] }))).status, 204, "a resend that frees rows still works");
  db.close();
});

test("db_adds_the_ping_tables_to_a_database_that_has_days", () => {
  const path = join(dir(), "c.db"), first = dir();
  writeFileSync(join(first, "0001_init.sql"), readFileSync(new URL("../migrations/0001_init.sql", import.meta.url)));
  const old = new DatabaseSync(path);   // as the collector before /v1/ping left it
  migrate(old, pathToFileURL(first + "/"));
  old.prepare(INSERT).run(INSTALL, "2026-12-07", "0.2.22", "linux", 3);
  old.close();
  openDB(path).close();
  assert.deepEqual(read(path, "PRAGMA user_version"), [{ user_version: 2 }]);
  assert.deepEqual(read(path, "SELECT hubs FROM install_day"), [{ hubs: 3 }]);
  assert.deepEqual(read(path, "SELECT COUNT(*) AS n FROM ping_day"), [{ n: 0 }]);
});

const pages = (path) => { const [a] = read(path, "PRAGMA page_count"), [b] = read(path, "PRAGMA freelist_count"); return a.page_count - b.freelist_count; };
const id = (i) => i.toString(16).padStart(32, "0");
const BIG = Array.from({ length: 200 }, (_, i) => ({ hub: i.toString(16).padStart(16, "0"), model: "other", input: 1, output: 1, cache_write: 1, cache_read: 1 }));

test("db_grows_by_a_daily_limit_then_503_until_the_next_day", async () => {
  const path = join(dir(), "c.db"), LIMIT = 64;
  let clock = Date.parse("2026-12-08T12:00:00Z"), n = 0;
  const db = openDB(path, { maxDayBytes: LIMIT * 4096, now: () => clock });
  const start = pages(path);
  const flood = async () => { let sent = 0; while ((await send(db, day({ install: id(n), usage: BIG }))).status === 204) { n++; sent++; assert.ok(n < 1000, "no limit"); } return sent; };
  assert.ok(await flood() > 5, "reports are taken up to the limit");
  assert.ok(pages(path) - start <= LIMIT, `grew ${pages(path) - start} pages`);
  assert.equal(read(path, "SELECT * FROM install_day").length, n, "the refused report left no row");
  assert.equal(read(path, "SELECT * FROM usage_day").length, n * 200);
  assert.equal((await send(db, day({ install: id(0), usage: BIG }))).status, 204, "a resend needs no new space");

  clock = Date.parse("2026-12-08T23:59:59Z");
  assert.equal((await send(db, day({ install: id(n), usage: BIG }))).status, 503, "still the same UTC day");
  clock = Date.parse("2026-12-09T00:00:00Z");
  const second = pages(path);
  assert.ok(await flood() > 5, "the next UTC day takes reports again");
  assert.ok(pages(path) - second <= LIMIT, `grew ${pages(path) - second} pages`);
  db.close();
});

test("db_takes_reports_again_after_a_cleanup_on_the_same_day", async () => {
  const path = join(dir(), "c.db");
  const db = openDB(path, { maxDayBytes: 64 * 4096, now });
  let n = 0;
  while ((await send(db, day({ install: id(n), usage: BIG }))).status === 204) assert.ok(++n < 1000, "no limit");
  const other = new DatabaseSync(path);   // as scripts/delete.js: its own connection
  other.exec("DELETE FROM usage_day; DELETE FROM install_day");
  other.close();
  assert.equal((await send(db, day({ install: id(n), usage: BIG }))).status, 204);
  db.close();
});

test("db_a_cleanup_of_older_days_does_not_raise_the_limit", async () => {
  const path = join(dir(), "c.db"), LIMIT = 64;
  let clock = Date.parse("2026-12-08T12:00:00Z"), n = 0;
  const db = openDB(path, { maxDayBytes: LIMIT * 4096, now: () => clock });
  const flood = async () => { while ((await send(db, day({ install: id(n), usage: BIG }))).status === 204) assert.ok(++n < 1000, "no limit"); };
  await flood();
  clock += 864e5;
  assert.equal((await send(db, day({ install: "f".repeat(32), usage: [] }))).status, 204);   // the new day begins with a full database
  const other = new DatabaseSync(path);
  other.exec("DELETE FROM usage_day; DELETE FROM install_day");
  other.close();
  const low = pages(path);
  await flood();
  assert.ok(pages(path) - low <= LIMIT, `grew ${pages(path) - low} pages`);
  db.close();
});

test("db_default_daily_limit_is_a_small_part_of_the_cap", () => {
  assert.equal(MAX_DAY_BYTES, 20 * 1024 * 1024);
  assert.ok(MAX_DB_BYTES / MAX_DAY_BYTES >= 20, "a flood needs 20 days to fill the database");
});
