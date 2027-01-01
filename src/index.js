// ade-metrics: POST /v1/day takes one install's day, ade's v1 JSON (story A57b), and POST /v1/ping takes one product's
// day of counts. Both are stored in env.DB (db.js). Nothing else is served. Only the method, the URL and the body of
// a request are read: never the address or any other field. The clock is read to refuse days that ade would not send;
// the time is never stored.
import { isV1 } from "./v1.js";
import { isPing } from "./ping.js";

const MAX_BYTES = 65536;   // the largest compact v1 day (200 entries, 40-character models, counts at the cap) fits; a ping is far smaller
const USAGE_ROWS = "INSERT INTO usage_day (install, day, hub, model, input, output, cache_write, cache_read) "
  + "SELECT ?, ?, json_extract(value, '$.hub'), json_extract(value, '$.model'), json_extract(value, '$.input'), "
  + "json_extract(value, '$.output'), json_extract(value, '$.cache_write'), json_extract(value, '$.cache_read') "
  + "FROM json_each(?)";   // all entries in one statement: a batch stays at four statements
const COUNT_ROWS = "INSERT INTO ping_count (install, day, app, metric, n) SELECT ?, ?, ?, key, value FROM json_each(?)";

// Each route's check, and the statements that replace what was stored under the same key.
function day(db, d) {
  const key = [d.install, d.day];
  return [
    db.prepare("DELETE FROM usage_day WHERE install = ? AND day = ?").bind(...key),
    db.prepare("DELETE FROM install_day WHERE install = ? AND day = ?").bind(...key),
    db.prepare("INSERT INTO install_day (install, day, ade, os, hubs) VALUES (?, ?, ?, ?, ?)").bind(...key, d.ade, d.os, d.hubs),
    db.prepare(USAGE_ROWS).bind(...key, JSON.stringify(d.usage)),
  ];
}
function ping(db, d) {
  const key = [d.install, d.day, d.app];
  return [
    db.prepare("DELETE FROM ping_count WHERE install = ? AND day = ? AND app = ?").bind(...key),
    db.prepare("DELETE FROM ping_day WHERE install = ? AND day = ? AND app = ?").bind(...key),
    db.prepare("INSERT INTO ping_day (install, day, app, version, os, os_version, arch) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(...key, d.version, d.os, d.os_version, d.arch),
    db.prepare(COUNT_ROWS).bind(...key, JSON.stringify(d.counts)),
  ];
}
const ROUTES = new Map([["/v1/day", [isV1, day]], ["/v1/ping", [isPing, ping]]]);

// A sender goes back 7 days at most. The slack is for clocks that are off. A flood can't spread over other days.
const DAYS_BACK = 10, DAYS_AHEAD = 1;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const inWindow = (day, now) => day >= utcDay(now - DAYS_BACK * 864e5) && day <= utcDay(now + DAYS_AHEAD * 864e5);

const reply = (status) => new Response(null, { status });

async function readAtMost(stream, max) {   // the body's bytes, or null once it is past max
  const out = new Uint8Array(max);
  let size = 0;
  if (stream) {
    const reader = stream.getReader();
    for (let r; !(r = await reader.read()).done;) {
      if (size + r.value.byteLength > max) { await reader.cancel(); return null; }
      out.set(r.value, size);
      size += r.value.byteLength;
    }
  }
  return out.subarray(0, size);
}

export default {
  async fetch(request, env) {
    const route = request.method === "POST" && ROUTES.get(new URL(request.url).pathname);
    if (!route) return reply(404);
    const [accepts, statements] = route;
    const body = await readAtMost(request.body, MAX_BYTES);
    if (!body) return reply(413);
    let d;
    try { d = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); } catch { return reply(400); }
    if (!accepts(d) || !inWindow(d.day, (env.now ?? Date.now)())) return reply(400);   // refused whole: nothing is trimmed
    try {
      await env.DB.batch(statements(env.DB, d));   // one batch, one transaction: a resend replaces what it sent before
    } catch { return reply(503); }   // the database failed, or is at a limit: the batch wrote nothing, and it can be sent again
    return reply(204);
  },
};
