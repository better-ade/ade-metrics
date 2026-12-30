// node scripts/restore.js <backup file> [--yes]: puts a copy made by backup.js back in place of all the live data.
// Without --yes it only checks and counts. The server can keep running: it sees the old data, then all of the restored
// data. A backup from an older schema is first brought up to this one, in the backup file itself.
import { existsSync, realpathSync } from "node:fs";
import { DatabaseSync, backup } from "node:sqlite";
import { migrate } from "../src/db.js";

const [file, yes, ...more] = process.argv.slice(2);
const path = process.env.DB_PATH || "/data/collector.db";
const stop = (message, code = 1) => { console.error(message); process.exit(code); };
if (!file || (yes !== undefined && yes !== "--yes") || more.length) stop("usage: node scripts/restore.js <backup file> [--yes]", 2);
for (const name of [file, path]) if (!existsSync(name)) stop(`${name} does not exist`);
if (realpathSync(file) === realpathSync(path)) stop("the backup is the live database");

const get = (db, query) => Object.values(db.prepare(query).get())[0];
const schema = (db) => JSON.stringify(db.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY name").all());
const count = (db) => `${get(db, "SELECT COUNT(*) FROM install_day")} install days, ${get(db, "SELECT COUNT(*) FROM ping_day")} ping reports`;

const live = new DatabaseSync(path), copy = new DatabaseSync(file);
live.exec("PRAGMA busy_timeout = 5000");
try {
  if (get(copy, "PRAGMA integrity_check") !== "ok") throw new Error("it is damaged");
  if (get(copy, "PRAGMA user_version") < 1) throw new Error("it has no collector data");
  migrate(copy);
  if (get(copy, "PRAGMA user_version") !== get(live, "PRAGMA user_version") || schema(copy) !== schema(live))
    throw new Error("its schema is not the live one");
} catch (e) { stop(`${file} can't be restored: ${e.message}`); }

console.log(`${count(live)} now`);
console.log(`${count(copy)} in the backup`);
if (!yes) { console.log("add --yes to replace what is there now with the backup"); process.exit(0); }
await backup(copy, path, { rate: 2 ** 30 });   // every page in one step, so one transaction
live.exec("PRAGMA wal_checkpoint(TRUNCATE)");
console.log(`restored: ${count(live)}`);
copy.close();
live.close();
