// ade-metrics (story A57b): POST /v1/day takes one install's day, ade's v1 JSON, and stores it in env.DB (db.js).
// Nothing else is served. Only the method, the URL and the body are read: never the address, any other field, or the time.
import { isV1 } from "./v1.js";

const MAX_BYTES = 65536;   // the largest compact v1 day (200 entries, 40-character models, counts at the cap) fits
const USAGE_ROWS = "INSERT INTO usage_day (install, day, hub, model, input, output, cache_write, cache_read) "
  + "SELECT ?, ?, json_extract(value, '$.hub'), json_extract(value, '$.model'), json_extract(value, '$.input'), "
  + "json_extract(value, '$.output'), json_extract(value, '$.cache_write'), json_extract(value, '$.cache_read') "
  + "FROM json_each(?)";   // all entries in one statement: a batch stays at four statements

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
    if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/day") return reply(404);
    const body = await readAtMost(request.body, MAX_BYTES);
    if (!body) return reply(413);
    let d;
    try { d = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); } catch { return reply(400); }
    if (!isV1(d)) return reply(400);   // refused whole: nothing is trimmed
    const db = env.DB, key = [d.install, d.day];
    try {
      await db.batch([   // one batch, one transaction: a resend of a day replaces that day
        db.prepare("DELETE FROM usage_day WHERE install = ? AND day = ?").bind(...key),
        db.prepare("DELETE FROM install_day WHERE install = ? AND day = ?").bind(...key),
        db.prepare("INSERT INTO install_day (install, day, ade, os, hubs) VALUES (?, ?, ?, ?, ?)").bind(...key, d.ade, d.os, d.hubs),
        db.prepare(USAGE_ROWS).bind(...key, JSON.stringify(d.usage)),
      ]);
    } catch { return reply(503); }   // the database failed: the batch wrote nothing, and the day can be sent again
    return reply(204);
  },
};
