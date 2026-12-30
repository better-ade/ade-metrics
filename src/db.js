// The D1 calls the handler makes (prepare, bind, batch), over a SQLite file with Node's built-in node:sqlite.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const MIGRATIONS = new URL("../migrations/", import.meta.url);
// The database file stops growing here and a day that needs more is a 503. Anyone can send made-up installs, so
// without a cap they could fill the volume. It leaves room on a 1 GB volume for the log and one backup copy.
export const MAX_DB_BYTES = 400 * 1024 * 1024;
// How much the data may grow in one UTC day; past it, a report that needs new space is a 503 until the next day. So a
// flood needs 20 days, not seconds, to reach the cap. Kept in memory only: a restart starts the day's count again.
export const MAX_DAY_BYTES = 20 * 1024 * 1024;

function transaction(sql, work) {
  sql.exec("BEGIN IMMEDIATE");
  try {
    const out = work();
    sql.exec("COMMIT");
    return out;
  } catch (e) {
    try { sql.exec("ROLLBACK"); } catch { /* SQLite has already rolled it back, as after a full database */ }
    throw e;
  }
}

// Applies each NNNN_name.sql past the file's user_version, in order, each in its own transaction. No table of our own.
export function migrate(sql, folder = MIGRATIONS) {
  const done = sql.prepare("PRAGMA user_version").get().user_version;
  for (const name of readdirSync(folder).filter((n) => /^[0-9]{4}_.*\.sql$/.test(n)).sort()) {
    const number = Number(name.slice(0, 4));
    if (number > done) transaction(sql, () => {
      sql.exec(readFileSync(new URL(name, folder), "utf8"));
      sql.exec(`PRAGMA user_version = ${number}`);
    });
  }
}

export function openDB(path, { maxBytes = MAX_DB_BYTES, maxDayBytes = MAX_DAY_BYTES, now = Date.now } = {}) {
  const sql = new DatabaseSync(path);
  sql.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL");   // 204 means on disk
  migrate(sql);
  const pragma = (name) => sql.prepare(`PRAGMA ${name}`).get()[name];
  const pageSize = pragma("page_size");
  sql.exec(`PRAGMA max_page_count = ${Math.ceil(maxBytes / pageSize)}`);
  const used = () => pragma("page_count") - pragma("freelist_count");   // pages that hold data
  let today, base;   // the UTC day, and the pages in use when it began (or fewer, after a cleanup)
  const statement = (text, values) => ({ text, values, bind: (...v) => statement(text, v) });
  return {
    prepare: (text) => statement(text, []),
    // All or nothing. It runs without yielding, so two requests never share a transaction.
    async batch(list) {
      return transaction(sql, () => {
        const day = Math.floor(now() / 864e5), before = used();
        if (day !== today || before < base) { today = day; base = before; }
        const results = list.map((s) => {
          sql.prepare(s.text).run(...s.values);
          return { success: true, results: [] };
        });
        const after = used();
        if (after > before && (after - base) * pageSize > maxDayBytes) throw new Error("the day's growth limit is reached");
        return results;
      });
    },
    close: () => sql.close(),
  };
}
