// The collector on Fly, AC 7: reading the numbers and copying the database while the server has it open.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { openDB } from "../src/db.js";

const run = (script, path, ...args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning",
  fileURLToPath(new URL(`../scripts/${script}`, import.meta.url)), ...args], { env: { ...process.env, DB_PATH: path }, encoding: "utf8" });

async function filled() {
  const root = mkdtempSync(join(tmpdir(), "ade-metrics-")), path = join(root, "c.db");
  const db = openDB(path);   // left open: the server is running
  await db.batch([db.prepare("INSERT INTO install_day VALUES (?, ?, ?, ?, ?)").bind("0".repeat(32), "2026-12-07", "0.2.22", "linux", 3)]);
  return { root, path, db };
}

test("backup_copies_a_running_database_and_never_overwrites", async () => {
  const { root, path, db } = await filled(), copy = join(root, "backup.db");
  const first = run("backup.js", path, copy);
  assert.equal(first.status, 0, first.stderr);
  const sql = new DatabaseSync(copy);
  assert.equal(sql.prepare("SELECT hubs FROM install_day").get().hubs, 3);
  sql.close();
  assert.notEqual(run("backup.js", path, copy).status, 0, "an existing file is refused");
  assert.notEqual(run("backup.js", path).status, 0, "no target");
  assert.notEqual(run("backup.js", join(root, "none.db"), join(root, "x.db")).status, 0, "no database");
  db.close();
});

test("query_reads_and_cannot_write", async () => {
  const { path, db } = await filled();
  const read = run("query.js", path, "SELECT day, hubs FROM install_day");
  assert.equal(read.status, 0, read.stderr);
  assert.equal(read.stdout, '{"day":"2026-12-07","hubs":3}\n');
  assert.notEqual(run("query.js", path, "DELETE FROM install_day").status, 0);
  assert.notEqual(run("query.js", path).status, 0, "no query");
  assert.equal(run("query.js", path, "SELECT COUNT(*) AS n FROM install_day").stdout, '{"n":1}\n');
  db.close();
});

test("query_reads_pings_and_cannot_write_them", async () => {
  const { path, db } = await filled();
  await db.batch([db.prepare("INSERT INTO ping_day VALUES (?, ?, ?, ?, ?, ?, ?)").bind("0".repeat(32), "2026-12-07", "brain", "1.0.0", "linux", "6.8", "arm64"),
    db.prepare("INSERT INTO ping_count VALUES (?, ?, ?, ?, ?)").bind("0".repeat(32), "2026-12-07", "brain", "hubs", 2)]);
  const read = run("query.js", path, "SELECT app, metric, SUM(n) AS n FROM ping_count GROUP BY app, metric");
  assert.equal(read.status, 0, read.stderr);
  assert.equal(read.stdout, '{"app":"brain","metric":"hubs","n":2}\n');
  for (const table of ["ping_day", "ping_count"]) assert.notEqual(run("query.js", path, `DELETE FROM ${table}`).status, 0, table);
  db.close();
});

const DAY = "INSERT INTO install_day VALUES (?, ?, ?, ?, ?)";
const hubs = (path) => { const s = new DatabaseSync(path, { readOnly: true }); try { return s.prepare("SELECT hubs FROM install_day ORDER BY hubs").all().map((r) => r.hubs); } finally { s.close(); } };

test("restore_puts_a_backup_back_under_a_running_server", async () => {
  const { root, path, db } = await filled(), copy = join(root, "backup.db");
  assert.equal(run("backup.js", path, copy).status, 0);
  for (let i = 0; i < 300; i++) await db.batch([db.prepare(DAY).bind(String(i).padStart(32, "a"), "2026-12-08", "0.2.22", "linux", 9)]);

  const dry = run("restore.js", path, copy);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /301 install days[^\n]*now[\s\S]*1 install days[^\n]*backup[\s\S]*--yes/);
  assert.equal(hubs(path).length, 301, "without --yes nothing changes");

  const out = run("restore.js", path, copy, "--yes");
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(hubs(path), [3]);
  await db.batch([db.prepare(DAY).bind("b".repeat(32), "2026-12-08", "0.2.22", "linux", 4)]);   // the open server goes on
  db.close();
  assert.deepEqual(hubs(path), [3, 4]);
  const sql = new DatabaseSync(path);
  assert.equal(sql.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.equal(sql.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  sql.close();
});

test("restore_brings_an_older_backup_up_to_this_schema", async () => {
  const { root, path, db } = await filled(), copy = join(root, "old.db"), old = new DatabaseSync(copy);
  old.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8") + "PRAGMA user_version = 1");
  old.prepare(DAY).run("c".repeat(32), "2026-12-01", "0.2.22", "linux", 7);
  old.close();
  const out = run("restore.js", path, copy, "--yes");
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(hubs(path), [7]);
  await db.batch([db.prepare("INSERT INTO ping_day VALUES (?, ?, ?, ?, ?, ?, ?)").bind("0".repeat(32), "2026-12-07", "brain", "1.0.0", "linux", "6.8", "arm64")]);
  db.close();
});

test("restore_refuses_what_is_not_a_backup", async () => {
  const { root, path, db } = await filled();
  const make = (name, sql) => { const file = join(root, name), s = new DatabaseSync(file); s.exec(sql); s.close(); return file; };
  writeFileSync(join(root, "text.db"), "not a database, ".repeat(100));
  const good = join(root, "good.db");
  assert.equal(run("backup.js", path, good).status, 0);
  const whole = readFileSync(good);
  writeFileSync(join(root, "cut.db"), whole.subarray(0, whole.length - 4096));   // a copy that stopped half way
  const wider = join(root, "wider.db");   // this release's version number, another schema
  writeFileSync(wider, whole);
  make("wider.db", "ALTER TABLE install_day ADD COLUMN ip TEXT");
  const disorder = join(root, "disorder.db");   // damage that only the integrity check sees: a key out of order
  make("disorder.db", readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8") + readFileSync(new URL("../migrations/0002_ping.sql", import.meta.url), "utf8")
    + `PRAGMA user_version = 2; INSERT INTO install_day VALUES ('${"1".repeat(32)}', '2026-12-01', '0.2.22', 'linux', 1), ('${"2".repeat(32)}', '2026-12-01', '0.2.22', 'linux', 1)`);
  const bytes = readFileSync(disorder);
  bytes.write("9".repeat(32), bytes.indexOf("1".repeat(32)));
  writeFileSync(disorder, bytes);
  assert.match(run("restore.js", path, wider, "--yes").stderr, /its schema is not the live one/);
  assert.match(run("restore.js", path, disorder, "--yes").stderr, /it is damaged/);
  for (const args of [[], [join(root, "none.db"), "--yes"], [join(root, "text.db"), "--yes"], [join(root, "cut.db"), "--yes"],
    [make("empty.db", "PRAGMA user_version = 0"), "--yes"], [make("other.db", "CREATE TABLE x (y); PRAGMA user_version = 2"), "--yes"],
    [make("newer.db", "PRAGMA user_version = 9999"), "--yes"], [path, "--yes"], [good, "--force"], [good, "--yes", "x"]])
    assert.notEqual(run("restore.js", path, ...args).status, 0, args.join(" "));
  assert.ok(!existsSync(join(root, "none.db")), "none is made");
  assert.notEqual(run("restore.js", join(root, "nolive.db"), good, "--yes").status, 0, "no live database: the wrong path");
  assert.ok(!existsSync(join(root, "nolive.db")));
  assert.deepEqual(hubs(path), [3], "the live database is as it was");
  db.close();
});

test("restore_waits_for_a_busy_server_and_gives_up_cleanly", { timeout: 30_000 }, async () => {
  const { root, path, db } = await filled(), copy = join(root, "backup.db");
  assert.equal(run("backup.js", path, copy).status, 0);
  await db.batch([db.prepare(DAY).bind("d".repeat(32), "2026-12-08", "0.2.22", "linux", 9)]);
  const restore = (ms) => new Promise((resolve) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", fileURLToPath(new URL("../scripts/restore.js", import.meta.url)), copy, "--yes"],
      { env: { ...process.env, DB_PATH: path, RESTORE_WAIT_MS: String(ms) }, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("close", (status) => resolve({ status, stderr }));
  });
  const writer = new DatabaseSync(path);
  writer.exec("BEGIN IMMEDIATE");   // a report being written
  const never = await restore(300);
  assert.equal(never.status, 1);
  assert.equal(never.stderr, "the database is busy: nothing was changed; run it again\n");
  assert.deepEqual(hubs(path), [3, 9]);

  const waits = restore(20_000);
  await new Promise((r) => setTimeout(r, 1000));
  writer.exec("COMMIT");
  assert.deepEqual(await waits, { status: 0, stderr: "" });
  assert.deepEqual(hubs(path), [3]);
  writer.close();
  db.close();
});
