// node scripts/delete.js day <YYYY-MM-DD> [--yes]   or   node scripts/delete.js install <32 hex> [--yes]
// Takes made-up rows out. Without --yes it only counts. It works in small steps and empties the write-ahead log after
// each one, so it needs little free space, and the server can keep running.
import { DatabaseSync } from "node:sqlite";

const [by, value, yes, ...more] = process.argv.slice(2);
const FORM = { day: /^\d{4}-\d{2}-\d{2}$/, install: /^[0-9a-f]{32}$/ };
if (!Object.hasOwn(FORM, by) || !FORM[by].test(value ?? "") || (yes !== undefined && yes !== "--yes") || more.length) {
  console.error("usage: node scripts/delete.js day <YYYY-MM-DD> [--yes] | install <32 hex> [--yes]");
  process.exit(2);
}
const path = process.env.DB_PATH || "/data/collector.db";
const read = new DatabaseSync(path, { readOnly: true });   // a missing database fails here, so none is made
const count = (table) => read.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${by} = ?`).get(value).n;
const report = `${count("install_day")} install days, ${count("usage_day")} usage rows`;
read.close();
if (!yes) {
  console.log(`${report} would be deleted; add --yes to delete them`);
  process.exit(0);
}

const db = new DatabaseSync(path);
db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL");
const next = db.prepare(`SELECT install, day FROM install_day WHERE ${by} = ? AND (install, day) > (?, ?) ORDER BY install, day LIMIT 100`);
const drop = ["usage_day", "install_day"].map((table) => db.prepare(`DELETE FROM ${table} WHERE install = ? AND day = ?`));
let installDays = 0, usageRows = 0;
for (let last = ["", ""], rows; (rows = next.all(value, ...last)).length;) {
  db.exec("BEGIN IMMEDIATE");   // one step, one transaction: a day is never left half deleted
  for (const { install, day } of rows) {
    usageRows += Number(drop[0].run(install, day).changes);
    installDays += Number(drop[1].run(install, day).changes);
  }
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  last = [rows.at(-1).install, rows.at(-1).day];
}
db.close();
console.log(`${installDays} install days, ${usageRows} usage rows deleted`);
