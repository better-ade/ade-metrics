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
const usage = (n) => Array.from({ length: n }, (_, i) => ({ hub: i.toString(16).padStart(16, "0"), model: "other", input: 1, output: 1, cache_write: 1, cache_read: 1 }));
const send = async (db, install, day, n = 2) => (await worker.fetch(new Request("http://collector/v1/day",
  { method: "POST", body: JSON.stringify({ v: 1, install, ade: "0.2.22", os: "linux", day, hubs: 1, usage: usage(n) }) }), { DB: db })).status;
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
    ["install", "' OR 1=1 --", "--yes"], ["hub", A, "--yes"], ["day", "2026-12-01", "--force"], ["day", "2026-12-01", "--yes", "x"]])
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
