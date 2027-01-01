// POST /v1/ping: one product's day of content-free counts (.ade/context/collector-ping.md). The handler runs over the
// real env.DB (src/db.js) on a temporary SQLite file.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";
import { openDB } from "../src/db.js";

const CONTRACT = () => readFileSync(new URL("../.ade/context/collector-ping.md", import.meta.url), "utf8");
const INSTALL = "7c1f0b9e4a2d4c6e8f10a3b5c7d9e1f2", OTHER = "0123456789abcdef0123456789abcdef";
const KEYS = {
  terminal: ["launches", "active_minutes", "terminals_opened", "splits", "files_opened", "agent_sessions"],
  computer: ["computers_created", "computers_started", "computers_running", "opens", "shells", "stops"],
  brain: ["hubs", "project_folders", "ops_folders", "focus_sessions", "agent_runs", "tickets"],
};
const ping = (over = {}) => ({ v: 1, install: INSTALL, app: "terminal", version: "0.3.1", os: "macos", os_version: "15.6",
  arch: "arm64", day: "2026-12-07", counts: { launches: 3, splits: 0 }, ...over });

const now = () => Date.parse("2026-12-12T12:00:00Z");   // the collector's clock in these tests

function open() {
  const path = join(mkdtempSync(join(tmpdir(), "ade-metrics-")), "c.db"), db = openDB(path);
  let batches = 0;
  const env = { DB: { prepare: (t) => db.prepare(t), batch: (l) => { batches++; return db.batch(l); } }, now };
  const send = async (body, path = "/v1/ping", method = "POST") => (await worker.fetch(new Request("http://collector" + path,
    { method, body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), env)).status;
  const rows = (query) => { const s = new DatabaseSync(path, { readOnly: true }); try { return s.prepare(query).all().map((r) => ({ ...r })); } finally { s.close(); } };
  const all = () => [rows("SELECT * FROM ping_day ORDER BY install, day, app"), rows("SELECT * FROM ping_count ORDER BY install, day, app, metric")];
  return { db, env, send, rows, all, batches: () => batches };
}

test("ping_stores_one_row_per_report_and_one_per_count", async () => {
  const s = open();
  assert.equal(await s.send(ping()), 204);
  const key = { install: INSTALL, day: "2026-12-07", app: "terminal" };
  assert.deepEqual(s.all(), [[{ ...key, version: "0.3.1", os: "macos", os_version: "15.6", arch: "arm64" }],
    [{ ...key, metric: "launches", n: 3 }, { ...key, metric: "splits", n: 0 }]], "a key left out has no row");
  s.db.close();
});

test("ping_takes_every_listed_key_of_each_app_and_empty_counts", async () => {
  const s = open();
  for (const [app, keys] of Object.entries(KEYS))
    assert.equal(await s.send(ping({ app, counts: Object.fromEntries(keys.map((k) => [k, 1000000])) })), 204, app);
  assert.equal(s.rows("SELECT * FROM ping_count").length, 18);
  for (const [i, over] of [{ counts: {} }, { os: "windows", os_version: "11" }, { os: "linux", arch: "x86_64" }, { arch: "other" }].entries())
    assert.equal(await s.send(ping({ day: `2026-12-1${i}`, ...over })), 204, JSON.stringify(over));
  assert.equal(s.rows("SELECT * FROM ping_day").length, 7);
  s.db.close();
});

test("ping_resend_replaces_that_report_only", async () => {
  const s = open();
  for (const d of [ping(), ping({ app: "brain", counts: { hubs: 1 } }), ping({ day: "2026-12-06" }), ping({ install: OTHER })])
    assert.equal(await s.send(d), 204);
  assert.equal(await s.send(ping({ version: "0.3.2", counts: { files_opened: 9 } })), 204);
  const mine = `install = '${INSTALL}' AND day = '2026-12-07' AND app = 'terminal'`;
  assert.deepEqual(s.rows(`SELECT version FROM ping_day WHERE ${mine}`), [{ version: "0.3.2" }]);
  assert.deepEqual(s.rows(`SELECT metric, n FROM ping_count WHERE ${mine}`), [{ metric: "files_opened", n: 9 }]);
  assert.deepEqual([s.rows("SELECT * FROM ping_day").length, s.rows("SELECT * FROM ping_count").length], [4, 6], "the rest stay");
  s.db.close();
});

test("ping_refuses_bad_input_whole", async () => {
  const s = open();
  const without = (key) => { const d = ping(); delete d[key]; return d; };
  const text = JSON.stringify(ping());
  const cases = [
    ["GET", 404, undefined, "/v1/ping", "GET"],
    ["PUT", 404, ping(), "/v1/ping", "PUT"],
    ["trailing slash", 404, ping(), "/v1/ping/"],
    ["65537 bytes", 413, text + " ".repeat(65537 - text.length)],
    ["not JSON", 400, "{"],
    ["null", 400, "null"],
    ["an array", 400, [ping()]],
    ...["v", "install", "app", "version", "os", "os_version", "arch", "day", "counts"].map((k) => [`no ${k}`, 400, without(k)]),
    ["unknown key", 400, ping({ path: "/Users/x" })],
    ["__proto__ key", 400, text.replace("{", '{"__proto__":{},')],
    ["v is 2", 400, ping({ v: 2 })],
    ["install upper case", 400, ping({ install: INSTALL.toUpperCase() })],
    ["install 31 hex", 400, ping({ install: INSTALL.slice(1) })],
    ["app unknown", 400, ping({ app: "cli" })],
    ["app is an array", 400, ping({ app: ["terminal"] })],
    ["app toString", 400, ping({ app: "toString" })],
    ["version v1.0.0", 400, ping({ version: "v1.0.0" })],
    ["version 1.0", 400, ping({ version: "1.0" })],
    ["os darwin", 400, ping({ os: "darwin" })],
    ["os_version 15.6.1", 400, ping({ os_version: "15.6.1" })],
    ["os_version text", 400, ping({ os_version: "Sequoia" })],
    ["os_version a number", 400, ping({ os_version: 15 })],
    ["arch aarch64", 400, ping({ arch: "aarch64" })],
    ["day Feb 30", 400, ping({ day: "2026-02-30" })],
    ["day 11 back", 400, ping({ day: "2026-12-01" })],
    ["day 2 ahead", 400, ping({ day: "2026-12-14" })],
    ["counts null", 400, ping({ counts: null })],
    ["counts an array", 400, ping({ counts: [] })],
    ["count key of another app", 400, ping({ counts: { hubs: 1 } })],
    ["count key unknown", 400, ping({ counts: { launches: 1, "/Users/x/secret.txt": 1 } })],
    ["count key __proto__", 400, text.replace('"splits"', '"__proto__"')],
    ["count negative", 400, ping({ counts: { launches: -1 } })],
    ["count fraction", 400, ping({ counts: { launches: 1.5 } })],
    ["count a string", 400, ping({ counts: { launches: "1" } })],
    ["count null", 400, ping({ counts: { launches: null } })],
    ["count past 10^6", 400, ping({ counts: { launches: 1000001 } })],
  ];
  for (const [name, status, body, path, method] of cases) assert.equal(await s.send(body, path, method), status, name);
  assert.equal(s.batches(), 0, "nothing was written");
  assert.deepEqual(s.all(), [[], []]);
  s.db.close();
});

test("ping_and_day_do_not_take_each_others_body", async () => {
  const s = open();
  assert.equal(await s.send(ping(), "/v1/day"), 400);
  assert.equal(await s.send({ v: 1, install: INSTALL, ade: "0.2.22", os: "macos", day: "2026-12-07", hubs: 1, usage: [] }), 400);
  assert.equal(s.batches(), 0);
  s.db.close();
});

test("ping_database_failure_is_503", async () => {
  const s = open();
  s.env.DB.batch = async () => { throw new Error("database or disk is full"); };
  assert.equal(await s.send(ping()), 503);
  assert.deepEqual(s.all(), [[], []]);
  s.db.close();
});

test("ping_contract_sample_is_accepted_and_lists_every_key", async () => {
  const s = open(), contract = CONTRACT();
  const json = /```json\n([\s\S]*?)```/.exec(contract);
  assert.ok(json, "the contract has a sample ping");
  assert.equal(await s.send(json[1]), 204);
  assert.equal(s.rows("SELECT install FROM ping_day")[0].install, "0".repeat(32), "easy to find and leave out");
  for (const key of Object.values(KEYS).flat()) assert.ok(contract.includes(`\`${key}\``), key);
  s.db.close();
});
