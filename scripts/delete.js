// node scripts/delete.js day <YYYY-MM-DD> [--yes]
// node scripts/delete.js days <first YYYY-MM-DD> <last YYYY-MM-DD> [--yes]   (both included)
// node scripts/delete.js install <32 hex> [--yes]
// Takes made-up rows out. Without --yes it only counts. It works in small steps and empties the write-ahead log after
// each one, so it needs little free space, and the server can keep running.
import { DatabaseSync } from "node:sqlite";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FORMS = {   // what each value must look like, and the rows it means
  day: [[DAY], "day = ?"],
  days: [[DAY, DAY], "day BETWEEN ? AND ?"],
  install: [[/^[0-9a-f]{32}$/], "install = ?"],
};
const [by, ...rest] = process.argv.slice(2);
const [forms, where] = Object.hasOwn(FORMS, by) ? FORMS[by] : [[]];
const values = rest.slice(0, forms.length), [yes, ...more] = rest.slice(forms.length);
if (!where || !forms.every((form, i) => form.test(values[i] ?? "")) || values[0] > values[1]
  || (yes !== undefined && yes !== "--yes") || more.length) {
  console.error("usage: node scripts/delete.js day <YYYY-MM-DD> [--yes] | days <first> <last> [--yes] | install <32 hex> [--yes]");
  process.exit(2);
}
const path = process.env.DB_PATH || "/data/collector.db";
const read = new DatabaseSync(path, { readOnly: true });   // a missing database fails here, so none is made
const count = (table) => read.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...values).n;
const report = [`${count("install_day")} install days, ${count("usage_day")} usage rows`,
  `${count("ping_day")} ping reports, ${count("ping_count")} ping counts`];
read.close();
if (!yes) {
  for (const line of report) console.log(`${line} would be deleted; add --yes to delete them`);
  process.exit(0);
}

const db = new DatabaseSync(path);
db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL");

// Deletes from a table of one row per key, and its child table, 100 keys at a time. Returns [child rows, rows].
function sweep(parent, child, key) {
  const columns = key.join(", "), marks = key.map(() => "?").join(", ");
  const next = db.prepare(`SELECT ${columns} FROM ${parent} WHERE ${where} AND (${columns}) > (${marks}) ORDER BY ${columns} LIMIT 100`);
  const drop = [child, parent].map((table) => db.prepare(`DELETE FROM ${table} WHERE ${key.map((c) => `${c} = ?`).join(" AND ")}`));
  const deleted = [0, 0];
  for (let last = key.map(() => ""), rows; (rows = next.all(...values, ...last)).length;) {
    db.exec("BEGIN IMMEDIATE");   // one step, one transaction: a report is never left half deleted
    for (const row of rows) drop.forEach((statement, i) => { deleted[i] += Number(statement.run(...key.map((c) => row[c])).changes); });
    db.exec("COMMIT");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    last = key.map((c) => rows.at(-1)[c]);
  }
  return deleted;
}

const [usageRows, installDays] = sweep("install_day", "usage_day", ["install", "day"]);
console.log(`${installDays} install days, ${usageRows} usage rows deleted`);
const [pingCounts, pingReports] = sweep("ping_day", "ping_count", ["install", "day", "app"]);
console.log(`${pingReports} ping reports, ${pingCounts} ping counts deleted`);
db.close();
