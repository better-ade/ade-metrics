// The process the image runs: open the database (which applies the schema), then serve. DB_PATH's folder must exist:
// on Fly it is the volume, and without the volume the start fails rather than write to a disk that is thrown away.
import { chownSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { openDB } from "./db.js";
import { createServer } from "./http.js";

const path = process.env.DB_PATH || "/data/collector.db";
const NODE_USER = 1000;   // the node user of the official image

if (process.getuid?.() === 0) {   // a new volume belongs to root: hand it over, then stop being root
  for (const file of [dirname(path), path, `${path}-wal`, `${path}-shm`])
    if (existsSync(file)) chownSync(file, NODE_USER, NODE_USER);
  process.setgroups([NODE_USER]);
  process.setgid(NODE_USER);
  process.setuid(NODE_USER);
}

const db = openDB(path);
const server = createServer({ DB: db });
server.listen(Number(process.env.PORT || 8080), "0.0.0.0", () => console.log(`ade-metrics: listening on ${server.address().port}`));

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => server.closeAllConnections(), 3000).unref();
});
