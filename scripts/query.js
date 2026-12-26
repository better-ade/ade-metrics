// node scripts/query.js "<SELECT ...>": one JSON line per row. The database is opened read-only.
import { DatabaseSync } from "node:sqlite";

const query = process.argv[2];
if (!query) { console.error('usage: node scripts/query.js "<SELECT ...>"'); process.exit(2); }
const db = new DatabaseSync(process.env.DB_PATH || "/data/collector.db", { readOnly: true });
for (const row of db.prepare(query).iterate()) console.log(JSON.stringify(row));
db.close();
