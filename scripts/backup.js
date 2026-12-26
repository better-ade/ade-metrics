// node scripts/backup.js <new file>: a consistent copy of the database, safe while the server runs.
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const target = process.argv[2];
if (!target) { console.error("usage: node scripts/backup.js <new file>"); process.exit(2); }
if (existsSync(target)) { console.error(`${target} exists: choose a new file`); process.exit(1); }
const db = new DatabaseSync(process.env.DB_PATH || "/data/collector.db", { readOnly: true });
db.prepare("VACUUM INTO ?").run(target);
db.close();
console.log(`copied to ${target}`);
