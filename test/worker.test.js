// Story A57b, AC 1-4 (and review F6: a failed store is 503): the Worker at POST /v1/day. env.DB is a fake that
// records prepare, bind and batch, and runs each batch in one transaction on Node's built-in SQLite, loaded with the
// real migration.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";
import { isV1 } from "../src/v1.js";

const ROOT = new URL("../", import.meta.url);
const MIGRATION = readdirSync(new URL("migrations/", ROOT)).sort().map(f => readFileSync(new URL(`migrations/${f}`, ROOT), "utf8")).join("\n");
const CONTRACT = readFileSync(new URL(".ade/context/collector-v1.md", ROOT), "utf8");
const ORIGIN = "https://ade-metrics.example.workers.dev";
const INSTALL = "7c1f0b9e4a2d4c6e8f10a3b5c7d9e1f2";
const OPUS = { hub: "a41e09c2b7d35f18", model: "claude-opus-5-5", input: 120345, output: 45012, cache_write: 300120, cache_read: 4501234 };
const OTHER = { hub: "0b5d2e7f91c3a468", model: "other", input: 1, output: 2, cache_write: 0, cache_read: 3 };

const day = (over = {}) => ({ v: 1, install: INSTALL, ade: "0.2.22", os: "macos", day: "2026-12-07", hubs: 2, usage: [OPUS, OTHER], ...over });
const now = () => Date.parse("2026-12-08T12:00:00Z");   // the collector's clock in these tests
const post = (body, path = "/v1/day", method = "POST") =>
  new Request(ORIGIN + path, { method, body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body) });

function fakeDB() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(MIGRATION);
  const calls = [];
  const statement = (text, values) => ({
    text, values,
    bind: (...v) => { calls.push(["bind", text, v]); return statement(text, v); },   // D1: a new bound statement
  });
  return {
    calls,
    prepare(text) { calls.push(["prepare", text]); return statement(text, []); },
    async batch(list) {   // D1: all or nothing
      calls.push(["batch", list.map(s => [s.text, s.values])]);
      sql.exec("BEGIN");
      try { for (const s of list) sql.prepare(s.text).run(...s.values); sql.exec("COMMIT"); }
      catch (e) { sql.exec("ROLLBACK"); throw e; }
      return list.map(() => ({ success: true, results: [] }));
    },
    rows: (table, where = "1") => sql.prepare(`SELECT * FROM ${table} WHERE ${where} ORDER BY 1, 2, 3, 4`).all().map(r => ({ ...r })),
    columns: table => sql.prepare(`PRAGMA table_info(${table})`).all().map(r => r.name),
  };
}
const send = (db, body) => worker.fetch(body instanceof Request ? body : post(body), { DB: db, now });
const usageRows = (d) => d.usage.map(u => ({ install: d.install, day: d.day, ...u })).sort((a, b) => a.hub.localeCompare(b.hub));

test("accepts_a_day", async () => {
  const db = fakeDB();
  const res = await send(db, day());
  assert.equal(res.status, 204);
  assert.equal(await res.text(), "");
  assert.deepEqual(db.rows("install_day"), [{ install: INSTALL, day: "2026-12-07", ade: "0.2.22", os: "macos", hubs: 2 }]);
  assert.deepEqual(db.rows("usage_day"), usageRows(day()), "one usage_day row per usage entry");
  assert.equal(db.calls.filter(c => c[0] === "batch").length, 1, "one batch");

  const empty = fakeDB();   // usage may be empty; linux, no hubs
  assert.equal((await send(empty, day({ os: "linux", hubs: 0, usage: [] }))).status, 204);
  assert.deepEqual(empty.rows("install_day"), [{ install: INSTALL, day: "2026-12-07", ade: "0.2.22", os: "linux", hubs: 0 }]);
  assert.deepEqual(empty.rows("usage_day"), []);

  const full = fakeDB();   // a body of exactly 65536 bytes is still taken
  const text = JSON.stringify(day());
  assert.equal((await send(full, post(text + " ".repeat(65536 - text.length)))).status, 204);
  assert.equal(full.rows("usage_day").length, 2);

  const largest = fakeDB();   // the largest v1 day: 200 entries, 40-character models, every count at the cap
  const big = day({ ade: "9999.9999.9999", hubs: 1000, usage: Array.from({ length: 200 }, (_, i) =>
    ({ hub: i.toString(16).padStart(16, "0"), model: "claude-" + "a".repeat(40), input: 1e12, output: 1e12, cache_write: 1e12, cache_read: 1e12 })) });
  assert.equal((await send(largest, big)).status, 204);
  assert.equal(largest.rows("usage_day").length, 200);
  assert.deepEqual(largest.rows("usage_day"), usageRows(big), "the counts are kept whole");

  const sample = fakeDB();   // the contract's sample day, which the README's deploy check sends
  const json = /```json\n([\s\S]*?)```/.exec(CONTRACT);
  assert.ok(json, "the contract has a sample day");
  assert.equal((await send(sample, post(json[1]))).status, 204);
  assert.equal(sample.rows("install_day").length, 1);
});

test("resend_replaces", async () => {
  const db = fakeDB();
  const OTHER_INSTALL = "0123456789abcdef0123456789abcdef";
  for (const d of [day(), day({ install: OTHER_INSTALL }), day({ day: "2026-12-06" })]) assert.equal((await send(db, d)).status, 204);

  const again = day({ ade: "0.2.23", hubs: 1, usage: [{ ...OPUS, input: 7, output: 8, cache_write: 9, cache_read: 10 }] });
  const before = db.calls.length;
  assert.equal((await send(db, again)).status, 204);
  const mine = `install = '${INSTALL}' AND day = '2026-12-07'`;
  assert.deepEqual(db.rows("install_day", mine), [{ install: INSTALL, day: "2026-12-07", ade: "0.2.23", os: "macos", hubs: 1 }]);
  assert.deepEqual(db.rows("usage_day", mine), usageRows(again), "only the new rows");
  assert.equal(db.rows("install_day").length, 3, "other installs and days are kept");
  assert.deepEqual(db.rows("usage_day", `install = '${OTHER_INSTALL}'`), usageRows(day({ install: OTHER_INSTALL })));
  assert.deepEqual(db.rows("usage_day", `day = '2026-12-06'`), usageRows(day({ day: "2026-12-06" })));

  const batches = db.calls.slice(before).filter(c => c[0] === "batch");
  assert.equal(batches.length, 1, "the delete and the writes are one batch");
  assert.deepEqual(batches[0][1].map(([text]) => text.split(/\s+/).slice(0, 3).join(" ")),
    ["DELETE FROM usage_day", "DELETE FROM install_day", "INSERT INTO install_day", "INSERT INTO usage_day"]);

  assert.equal((await send(db, day({ usage: [] }))).status, 204);   // a resend with no usage leaves none
  assert.deepEqual(db.rows("usage_day", mine), []);
  assert.equal(db.rows("install_day", mine).length, 1);
});

test("refuses_bad_input", async () => {
  const use = (over) => day({ usage: [{ ...OPUS, ...over }] });
  const without = (key) => { const d = day(); delete d[key]; return d; };
  const text = JSON.stringify(day());
  const many = (n) => day({ usage: Array.from({ length: n }, (_, i) => ({ ...OPUS, hub: i.toString(16).padStart(16, "0") })) });
  const cases = [
    ["GET", 404, post(undefined, "/v1/day", "GET")],
    ["PUT", 404, post(day(), "/v1/day", "PUT")],
    ["root path", 404, post(day(), "/")],
    ["other path", 404, post(day(), "/v1/days")],
    ["trailing slash", 404, post(day(), "/v1/day/")],
    ["65537 bytes", 413, post(text + " ".repeat(65537 - text.length))],
    ["32769 two-byte characters (65538 bytes)", 413, post("é".repeat(32769))],
    ["no body", 400, post(undefined)],
    ["not JSON", 400, post("{")],
    ["not UTF-8", 400, post(new Uint8Array([0x7b, 0xff, 0x7d]))],
    ["null", 400, post("null")],
    ["an array", 400, post([day()])],
    ["unknown key", 400, day({ ip: "203.0.113.7" })],
    ["__proto__ key", 400, post(text.replace("{", '{"__proto__":{},'))],
    ["missing key", 400, without("hubs")],
    ["unknown usage key", 400, use({ ts: 1 })],
    ["missing usage key", 400, day({ usage: [{ hub: OPUS.hub, model: OPUS.model, input: 1, output: 1, cache_write: 1 }] })],
    ["v is 2", 400, day({ v: 2 })],
    ["v is a string", 400, day({ v: "1" })],
    ["hubs is a string", 400, day({ hubs: "2" })],
    ["hubs is a fraction", 400, day({ hubs: 1.5 })],
    ["hubs is negative", 400, day({ hubs: -1 })],
    ["hubs is too many", 400, day({ hubs: 1001 })],
    ["usage is an object", 400, day({ usage: { 0: OPUS } })],
    ["usage entry is an array", 400, day({ usage: [Object.values(OPUS)] })],
    ["count is a string", 400, use({ input: "5" })],
    ["count is a fraction", 400, use({ output: 1.5 })],
    ["count is past 2^53", 400, use({ cache_read: 2 ** 53 })],
    ["count is past 10^12", 400, use({ input: 1e12 + 1 })],
    ["install is a number", 400, day({ install: 12345678901234567890123456789012 })],
    ["hub is a number", 400, use({ hub: 1234567890123456 })],
    ["model is an array", 400, use({ model: ["other"] })],
    ["day 2026-12-7", 400, day({ day: "2026-12-7" })],
    ["day 2026/12/07", 400, day({ day: "2026/12/07" })],
    ["day month 13", 400, day({ day: "2026-13-01" })],
    ["day Feb 30", 400, day({ day: "2026-02-30" })],
    ["day with a time", 400, day({ day: "2026-12-07T00:00:00Z" })],
    ["day with a newline", 400, day({ day: "2026-12-07\n" })],
    ["install 31 hex", 400, day({ install: INSTALL.slice(1) })],
    ["install 33 hex", 400, day({ install: INSTALL + "0" })],
    ["install upper case", 400, day({ install: INSTALL.toUpperCase() })],
    ["install not hex", 400, day({ install: "g" + INSTALL.slice(1) })],
    ["hub 15 hex", 400, use({ hub: OPUS.hub.slice(1) })],
    ["hub 17 hex", 400, use({ hub: OPUS.hub + "0" })],
    ["hub not hex", 400, use({ hub: "z" + OPUS.hub.slice(1) })],
    ["model gpt-4", 400, use({ model: "gpt-4" })],
    ["model claude-", 400, use({ model: "claude-" })],
    ["model of 41 characters", 400, use({ model: "claude-" + "a".repeat(41) })],
    ["model upper case", 400, use({ model: "Claude-opus-5-5" })],
    ["model with _", 400, use({ model: "claude-opus_5" })],
    ["model others", 400, use({ model: "others" })],
    ["negative input", 400, use({ input: -1 })],
    ["negative cache_read", 400, use({ cache_read: -5 })],
    ["os windows", 400, day({ os: "windows" })],
    ["os darwin", 400, day({ os: "darwin" })],
    ["ade v0.2.22", 400, day({ ade: "v0.2.22" })],
    ["ade 0.2", 400, day({ ade: "0.2" })],
    ["ade 0.2.22-rc1", 400, day({ ade: "0.2.22-rc1" })],
    ["ade is a number", 400, day({ ade: 0.2 })],
    ["a hub and model twice", 400, day({ usage: [OPUS, { ...OPUS, input: 1 }] })],
    ["201 usage entries", 400, many(201)],
  ];
  for (const [name, status, body] of cases) {
    const db = fakeDB();
    const res = await send(db, body);
    assert.equal(res.status, status, name);
    assert.deepEqual(db.calls, [], `${name}: nothing prepared, bound or written`);
    assert.deepEqual([db.rows("install_day"), db.rows("usage_day")], [[], []], name);
  }
  assert.equal(isV1(many(200)), true, "200 entries are a valid day: 201 are refused by the cap alone");
  assert.equal(isV1(many(201)), false);
});

test("day_window_is_10_days_back_and_1_ahead", async () => {
  const at = async (clock, d) => {
    const db = fakeDB();
    const { status } = await worker.fetch(post(day({ day: d })), { DB: db, now: () => Date.parse(clock) });
    assert.equal(db.calls.length > 0, status === 204, `${d}: only a day in the window reaches the database`);
    return status;
  };
  for (const [clock, d, status] of [
    ["2026-12-08T00:00:00Z", "2026-11-28", 204], ["2026-12-08T23:59:59Z", "2026-11-28", 204], ["2026-12-08T12:00:00Z", "2026-11-27", 400],
    ["2026-12-08T00:00:00Z", "2026-12-09", 204], ["2026-12-08T23:59:59Z", "2026-12-10", 400], ["2026-12-08T12:00:00Z", "0001-01-01", 400],
    ["2026-12-08T12:00:00Z", "9999-12-31", 400], ["2027-01-03T12:00:00Z", "2026-12-24", 204], ["2028-03-01T12:00:00Z", "2028-02-29", 204],
  ]) assert.equal(await at(clock, d), status, `${d} at ${clock}`);
  for (let back = 1; back <= 7; back++)   // every day ade can send, on the real clock (no env.now)
    assert.equal((await worker.fetch(post(day({ day: new Date(Date.now() - back * 864e5).toISOString().slice(0, 10) })), { DB: fakeDB() })).status, 204);
  assert.equal((await worker.fetch(post(day({ day: "2020-01-01" })), { DB: fakeDB() })).status, 400);
});

test("db_failure_is_503", async () => {
  const db = fakeDB();
  db.batch = async () => { throw new Error("D1_ERROR: the database is unavailable"); };
  const res = await send(db, day());
  assert.equal(res.status, 503);
  assert.equal(await res.text(), "");
  assert.deepEqual([db.rows("install_day"), db.rows("usage_day")], [[], []], "nothing is stored");
});

test("never_reads_ip", async () => {
  const src = readdirSync(new URL("src/", ROOT)).map(f => readFileSync(new URL(`src/${f}`, ROOT), "utf8")).join("\n");
  for (const name of ["cf-connecting-ip", "x-forwarded-for", "x-real-ip", "true-client-ip", "fly-client-ip"]) assert.ok(!src.toLowerCase().includes(name), name);
  assert.doesNotMatch(src, /\bcf\b/, "request.cf is never read");
  assert.doesNotMatch(src, /\b(headers|headersDistinct|rawHeaders|trailers|rawTrailers|remoteAddress|socket)\b/i, "no header or address is read");   // not headersTimeout

  const IP = "203.0.113.7";
  const real = new Request(ORIGIN + "/v1/day", { method: "POST", body: JSON.stringify(day()),
    headers: { "cf-connecting-ip": IP, "x-forwarded-for": IP, "x-real-ip": IP, "user-agent": "curl/8.7.1" } });
  const touched = new Set();
  const request = new Proxy(real, {   // records every look at the request
    get(t, p) { touched.add(String(p)); const v = Reflect.get(t, p, t); return typeof v === "function" ? v.bind(t) : v; },
    has(t, p) { touched.add(`in ${String(p)}`); return Reflect.has(t, p); },
    ownKeys(t) { touched.add("keys"); return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor(t, p) { touched.add(`own ${String(p)}`); return Reflect.getOwnPropertyDescriptor(t, p); },
  });
  const db = fakeDB();
  assert.equal((await send(db, request)).status, 204);
  assert.deepEqual([...touched].sort(), ["body", "method", "url"], "only the method, URL and body are read");
  assert.ok(!JSON.stringify([db.calls, db.rows("install_day"), db.rows("usage_day")]).includes(IP), "the address is nowhere");

  for (const table of ["install_day", "usage_day"])
    for (const column of db.columns(table)) assert.doesNotMatch(column, /ip|addr|header|agent|forward|country|time/i, `${table}.${column}`);
});
