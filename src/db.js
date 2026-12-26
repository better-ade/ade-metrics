// The D1 calls the handler makes (prepare, bind, batch), over a SQLite file with Node's built-in node:sqlite.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const MIGRATIONS = new URL("../migrations/", import.meta.url);
// The database file stops growing here and a day that needs more is a 503. Anyone can send made-up installs, so
// without a cap they could fill the volume. It leaves room on a 1 GB volume for the log and one backup copy.
export const MAX_DB_BYTES = 400 * 1024 * 1024;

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

export function openDB(path, { maxBytes = MAX_DB_BYTES } = {}) {
  const sql = new DatabaseSync(path);
  sql.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL");   // 204 means on disk
  migrate(sql);
  sql.exec(`PRAGMA max_page_count = ${Math.ceil(maxBytes / sql.prepare("PRAGMA page_size").get().page_size)}`);
  const statement = (text, values) => ({ text, values, bind: (...v) => statement(text, v) });
  return {
    prepare: (text) => statement(text, []),
    // All or nothing. It runs without yielding, so two requests never share a transaction.
    async batch(list) {
      return transaction(sql, () => list.map((s) => {
        sql.prepare(s.text).run(...s.values);
        return { success: true, results: [] };
      }));
    },
    close: () => sql.close(),
  };
}
