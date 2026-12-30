// Story A57b, AC 5 and 7, and the collector on Fly, AC 8: the schema, the Fly config, the image, README and runbook.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const INSTALL_DAY = ["install", "day", "ade", "os", "hubs"];
const USAGE_DAY = ["install", "day", "hub", "model", "input", "output", "cache_write", "cache_read"];
const PING_DAY = ["install", "day", "app", "version", "os", "os_version", "arch"];
const PING_COUNT = ["install", "day", "app", "metric", "n"];
const TABLES = ["install_day", "ping_count", "ping_day", "usage_day"];

function schema() {   // the migration, applied to an empty SQLite database
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(new URL("../migrations/", import.meta.url)).sort()) db.exec(read(`migrations/${file}`));
  const info = (table) => db.prepare(`PRAGMA table_info(${table})`).all();
  return {
    objects: db.prepare("SELECT type, name FROM sqlite_schema ORDER BY name").all().map(r => ({ ...r })),
    columns: (table) => info(table).map(c => c.name),
    key: (table) => info(table).filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name),
    count: (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n,
    run: (query) => db.prepare(query).all(),
  };
}

test("schema_is_the_allow_list", () => {
  const s = schema();
  assert.deepEqual(s.objects, TABLES.map(name => ({ type: "table", name })),
    "only these tables: no other table, index, view or trigger");
  assert.deepEqual(s.columns("install_day"), INSTALL_DAY);
  assert.deepEqual(s.key("install_day"), ["install", "day"]);
  assert.deepEqual(s.columns("usage_day"), USAGE_DAY);
  assert.deepEqual(s.key("usage_day"), ["install", "day", "hub", "model"]);
  assert.deepEqual(s.columns("ping_day"), PING_DAY);
  assert.deepEqual(s.key("ping_day"), ["install", "day", "app"]);
  assert.deepEqual(s.columns("ping_count"), PING_COUNT);
  assert.deepEqual(s.key("ping_count"), ["install", "day", "app", "metric"]);
  assert.deepEqual(TABLES.map(s.count), [0, 0, 0, 0], "the migrations write no rows");
  for (const table of TABLES)   // WITHOUT ROWID: no hidden rowid keeps the order rows came in
    assert.throws(() => s.run(`SELECT rowid FROM ${table}`), /no such column: rowid/, `${table} has no rowid`);
});

const lines = (path) => read(path).split("\n").map(l => l.replace(/\s+#.*$/, "").replace(/^#.*$/, "").trim()).filter(Boolean);

test("fly_config_is_one_small_machine_with_a_volume", () => {
  const toml = lines("fly.toml");
  const section = (header) => {   // the key lines of one section; "" is the top level
    const at = header ? toml.indexOf(header) : -1;
    if (header) assert.ok(at >= 0, `${header} is set`);
    const end = toml.findIndex((l, i) => i > at && l.startsWith("["));
    return toml.slice(at + 1, end < 0 ? undefined : end);
  };
  const has = (header, ...want) => { for (const w of want) assert.ok(section(header).includes(w), `${header} ${w}`); };
  has("", 'app = "ade-metrics"', 'kill_signal = "SIGTERM"');
  has("[env]", 'DB_PATH = "/data/collector.db"', 'PORT = "8080"');
  has("[mounts]", 'source = "ade_metrics_data"', 'destination = "/data"', "snapshot_retention = 14");
  has("[http_service]", "internal_port = 8080", "force_https = true", 'auto_stop_machines = "off"', "min_machines_running = 1");
  has("[http_service.concurrency]", 'type = "requests"', "soft_limit = 400", "hard_limit = 500");
  has("[checks.tcp]", 'type = "tcp"', "port = 8080");   // no health path: the contract serves POST /v1/day alone
  has("[[vm]]", 'size = "shared-cpu-1x"', 'memory = "512mb"');
  for (const gone of ["wrangler.toml"]) assert.ok(!existsSync(new URL(`../${gone}`, import.meta.url)), `${gone} is removed`);
});

test("image_has_the_code_and_installs_nothing", () => {
  const docker = lines("Dockerfile");
  assert.match(docker[0], /^FROM node:24-alpine@sha256:[0-9a-f]{64}$/, "pinned");
  for (const folder of ["src", "migrations", "scripts"]) assert.ok(docker.includes(`COPY ${folder} ./${folder}`), folder);
  assert.ok(!docker.some(l => /^RUN\b|^ADD\b|^COPY \. /.test(l)), "no install step, no whole-folder copy");
  assert.ok(docker.includes('CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]'));
  const pkg = JSON.parse(read("package.json"));
  assert.deepEqual([pkg.dependencies, pkg.devDependencies], [undefined, undefined], "no dependencies");
});

test("readme", () => {
  const readme = read("README.md");
  const s = schema();
  for (const column of new Set(TABLES.flatMap(s.columns)))
    assert.ok(readme.includes(`\`${column}\``), `the README lists ${column}`);
  assert.match(readme, /no IP address is kept/i);
  assert.match(readme, /`os`[^\n]*`macos`[^\n]*`linux`/, "the os allow-list");
  assert.match(readme, /docs\/runbook\.md/);
  assert.doesNotMatch(readme, /wrangler|workers\.dev/i);

  const runbook = read("docs/runbook.md");
  for (const step of ["fly apps create ade-metrics", "fly volumes create ade_metrics_data", "fly deploy --ha=false",
    "fly certs add metrics.ade.ardata.tech", "fly releases --image", "fly deploy --image", "fly scale count 0",
    "fly volumes snapshots list", "--snapshot-id", "node /app/scripts/backup.js", "fly ssh sftp get", "rm -f /data/backup.db",
    "node /app/scripts/delete.js day", "node /app/scripts/delete.js install", "collector-ping.md", "/v1/ping", "FROM ping_day",
    "node /app/scripts/delete.js days", "fly ssh sftp put", "node /app/scripts/restore.js", "https://ade-metrics.fly.dev/v1/day"])
    assert.ok(runbook.includes(step), `runbook step: ${step}`);
  assert.doesNotMatch(runbook, /fly scale count 1/, "from zero machines only a deploy brings one back");

  for (const block of runbook.matchAll(/```sh\n([\s\S]*?)```/g))
    assert.doesNotMatch(block[1], /metrics\.ade\.ardata\.tech/, "a check never needs the name that has no DNS yet");
  assert.equal(runbook.match(/s\/2026-12-07\/\$\(date -u \+%F\)\//g)?.length, 2, "each sample is sent with today's date, inside the day window");

  const queries = [...readme.matchAll(/```sql\n([\s\S]*?)```/g)].map(m => m[1].replace(/\s+/g, " "));
  assert.ok(queries.some(q => /COUNT\(/.test(q) && /FROM install_day/.test(q) && /GROUP BY day\b/.test(q)), "a query for daily installs");
  assert.ok(queries.some(q => /SUM\(input\)/.test(q) && /SUM\(output\)/.test(q) && /FROM usage_day/.test(q) && /GROUP BY day, model\b/.test(q)),
    "a query for tokens per model per day");
  assert.ok(queries.some(q => /FROM ping_day/.test(q) && /GROUP BY day, app\b/.test(q)), "a query for daily installs per product");
  assert.ok(queries.some(q => /SUM\(n\)/.test(q) && /FROM ping_count/.test(q) && /GROUP BY day, app, metric\b/.test(q)), "a query for the counts");
  for (const q of queries) assert.doesNotThrow(() => s.run(q), q);   // each runs on the real schema
});
