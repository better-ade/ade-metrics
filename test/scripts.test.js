// The collector on Fly, AC 7: reading the numbers and copying the database while the server has it open.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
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
