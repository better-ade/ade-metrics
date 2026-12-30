// The collector on Fly, AC 1, 4, 5 and 6: the handler behind Node's HTTP server, and the process that starts it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { connect } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { openDB } from "../src/db.js";
import { createServer } from "../src/http.js";

const dir = () => mkdtempSync(join(tmpdir(), "ade-metrics-"));
const INSTALL = "7c1f0b9e4a2d4c6e8f10a3b5c7d9e1f2";
const day = (over = {}) => ({ v: 1, install: INSTALL, ade: "0.2.22", os: "macos", day: "2026-12-07", hubs: 1, usage: [], ...over });
const now = () => Date.parse("2026-12-08T12:00:00Z");   // the collector's clock, but for the real process
const yesterday = () => new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const IP = "203.0.113.7";

async function serve(t, options, db = openDB(join(dir(), "c.db"))) {
  const server = createServer({ DB: db, now }, options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); db.close(); });
  return server.address().port;
}

const call = (port, { method = "POST", path = "/v1/day", body, headers = {}, chunked = false } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
    let text = "";
    res.on("data", (c) => { text += c; });
    res.on("end", () => resolve({ status: res.statusCode, text }));
  });
  req.on("error", reject);
  if (chunked) { req.write(body); req.end(); } else req.end(body);
});

const raw = (port, bytes) => new Promise((resolve) => {   // what the server answers to these bytes, until it closes
  const socket = connect(port, "127.0.0.1", () => socket.write(bytes));
  let text = "";
  socket.on("data", (c) => { text += c; });
  socket.on("error", () => {});
  socket.on("close", () => resolve(text));
});

test("server_takes_a_day_and_refuses_the_rest", async (t) => {
  const port = await serve(t);
  assert.deepEqual(await call(port, { body: JSON.stringify(day()) }), { status: 204, text: "" });
  assert.equal((await call(port, { body: JSON.stringify(day()), chunked: true })).status, 204);
  assert.equal((await call(port, { body: JSON.stringify(day()), headers: { expect: "100-continue" } })).status, 204);
  assert.equal((await call(port, { path: "/v1/day?x=1", body: JSON.stringify(day()) })).status, 204, "as the Worker: a query is not the path");
  for (const [method, path] of [["GET", "/v1/day"], ["GET", "/"], ["HEAD", "/v1/day"], ["PUT", "/v1/day"], ["TRACE", "/v1/day"],
    ["OPTIONS", "*"], ["POST", "//evil/v1/day"], ["POST", "http://elsewhere.test/v1/day"], ["POST", "/v1/day/"]])
    assert.deepEqual(await call(port, { method, path }), { status: 404, text: "" }, `${method} ${path}`);
  assert.equal((await call(port, { body: "{" })).status, 400);
  assert.equal((await call(port, { body: JSON.stringify(day({ ip: IP })) })).status, 400);
});

test("server_answers_413_before_the_whole_body_arrives", async (t) => {
  const port = await serve(t);
  for (const chunked of [false, true])
    assert.equal((await call(port, { body: Buffer.alloc(65537, 32), chunked })).status, 413, `chunked: ${chunked}`);
  const answer = await raw(port, "POST /v1/day HTTP/1.1\r\nHost: x\r\nContent-Length: 100000000\r\n\r\n" + " ".repeat(70000));
  assert.match(answer, /^HTTP\/1\.1 413 /, "answered and closed without the other 100 MB");
  assert.match(answer, /connection: close/i);
  assert.equal((await call(port, { body: JSON.stringify(day()) })).status, 204, "the server is still up");
});

test("server_drops_slow_and_broken_requests", { timeout: 20_000 }, async (t) => {
  const port = await serve(t, { requestMs: 500, headerMs: 300, checkMs: 50 });
  assert.match(await raw(port, "POST /v1/day HTTP/1.1\r\nHost: x\r\n"), /^HTTP\/1\.1 408 /, "headers never finished");
  const slow = await raw(port, "POST /v1/day HTTP/1.1\r\nHost: x\r\nContent-Length: 50\r\n\r\n{");
  assert.doesNotMatch(slow, / 204 /, "a body that stops is dropped");
  assert.match(await raw(port, "nonsense\r\n\r\n"), /^HTTP\/1\.1 400 /);
  const gone = connect(port, "127.0.0.1");
  await once(gone, "connect");
  gone.write("POST /v1/day HTTP/1.1\r\nHost: x\r\nContent-Length: 50\r\n\r\n{");
  gone.destroy();   // the client leaves half way
  assert.equal((await call(port, { body: JSON.stringify(day()) })).status, 204);
});

test("server_a_database_failure_is_503", async (t) => {
  const broken = { prepare: () => ({ bind: () => ({}) }), batch: async () => { throw new Error("disk"); }, close: () => {} };
  const port = await serve(t, {}, broken);
  assert.deepEqual(await call(port, { body: JSON.stringify(day()) }), { status: 503, text: "" });
});

async function start(t, path) {   // the real process, as the image runs it
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", fileURLToPath(new URL("../src/server.js", import.meta.url))],
    { env: { ...process.env, DB_PATH: path, PORT: "0" }, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  const out = { text: "" };
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (c) => { out.text += c; });
  const port = await new Promise((resolve, reject) => {
    child.stdout.on("data", () => { const m = /listening on (\d+)/.exec(out.text); if (m) resolve(Number(m[1])); });
    child.on("exit", (code) => reject(new Error(`exit ${code}: ${out.text}`)));
  });
  const stop = async (signal) => { child.kill(signal); const [code] = await once(child, "exit"); return code; };
  return { port, out, stop };
}

test("process_starts_with_the_schema_logs_no_request_and_stops_cleanly", async (t) => {
  const root = dir(), path = join(root, "c.db");
  let p = await start(t, path);
  const sneaky = { "fly-client-ip": IP, "x-forwarded-for": IP, forwarded: `for=${IP}`, "user-agent": "curl/8.7.1" };
  assert.equal((await call(p.port, { body: JSON.stringify(day({ day: yesterday() })), headers: sneaky })).status, 204);
  assert.equal((await call(p.port, { body: `{"ip":"${IP}"}`, headers: sneaky })).status, 400);
  assert.equal((await call(p.port, { method: "GET", path: `/${IP}`, headers: sneaky })).status, 404);
  for (const name of readdirSync(root)) assert.ok(!readFileSync(join(root, name)).includes(IP), `${name} holds no address`);
  assert.equal(await p.stop("SIGTERM"), 0);
  assert.equal(p.out.text, `ade-metrics: listening on ${p.port}\n`, "one start line and nothing about any request");

  p = await start(t, path);
  assert.equal(await p.stop("SIGINT"), 0);
  const sql = new DatabaseSync(path);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM install_day").get().n, 1);
  sql.close();
});

test("process_does_not_start_without_its_data_folder", async (t) => {
  await assert.rejects(start(t, join(dir(), "not-mounted", "c.db")), /exit 1/, "no volume: fail, never write elsewhere");
});
