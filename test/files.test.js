// Story A57b, AC 5-7: the schema, the Worker's config and the README.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const INSTALL_DAY = ["install", "day", "ade", "os", "hubs"];
const USAGE_DAY = ["install", "day", "hub", "model", "input", "output", "cache_write", "cache_read"];

function schema() {   // the migration, applied to an empty SQLite database
  const db = new DatabaseSync(":memory:");
  db.exec(read("migrations/0001_init.sql"));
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
  assert.deepEqual(s.objects, [{ type: "table", name: "install_day" }, { type: "table", name: "usage_day" }],
    "only the two tables: no other table, index, view or trigger");
  assert.deepEqual(s.columns("install_day"), INSTALL_DAY);
  assert.deepEqual(s.key("install_day"), ["install", "day"]);
  assert.deepEqual(s.columns("usage_day"), USAGE_DAY);
  assert.deepEqual(s.key("usage_day"), ["install", "day", "hub", "model"]);
  assert.deepEqual([s.count("install_day"), s.count("usage_day")], [0, 0], "the migration writes no rows");
  for (const table of ["install_day", "usage_day"])   // WITHOUT ROWID: no hidden rowid keeps the order rows came in
    assert.throws(() => s.run(`SELECT rowid FROM ${table}`), /no such column: rowid/, `${table} has no rowid`);
});

test("logs_off", () => {
  const toml = read("wrangler.toml");
  const lines = toml.split("\n").map(l => l.replace(/\s+#.*$/, "").replace(/^#.*$/, "").trim()).filter(Boolean);
  const section = (name) => {   // the key lines of one [section]; "" is the top level
    const at = name ? lines.indexOf(`[${name}]`) : -1;
    if (name) assert.ok(at >= 0, `[${name}] is set`);
    const end = lines.findIndex((l, i) => i > at && l.startsWith("["));
    return lines.slice(at + 1, end < 0 ? undefined : end);
  };
  assert.ok(section("observability").includes("enabled = false"), "[observability] enabled = false");
  assert.ok(section("").includes("workers_dev = true"), "workers_dev = true");
  assert.ok(!lines.some(l => /^(routes?|custom_domain)\s*=/.test(l) || l.includes("custom_domain")), "no routes");
  assert.doesNotMatch(toml, /logpush/i, "no logpush");
  assert.ok(!lines.some(l => /^tail_consumers\s*=|^\[\[tail_consumers\]\]/.test(l)), "no tail consumer");
  assert.ok(!lines.some(l => /^enabled\s*=\s*true/.test(l)), "nothing turns logs back on");
});

test("readme", () => {
  const readme = read("README.md");
  const s = schema();
  for (const column of new Set([...s.columns("install_day"), ...s.columns("usage_day")]))
    assert.ok(readme.includes(`\`${column}\``), `the README lists ${column}`);
  assert.match(readme, /no IP address is kept/i);
  for (const step of ["wrangler login", "wrangler d1 create ade-metrics", "wrangler d1 migrations apply ade-metrics --remote", "wrangler deploy"])
    assert.ok(readme.includes(step), `deploy step: ${step}`);
  assert.match(readme, /`os`[^\n]*`macos`[^\n]*`linux`/, "the os allow-list");
  assert.match(readme, /never run `wrangler tail`/i, "deploy: no live logs");
  assert.ok(readme.includes("`d1_migrations`"), "the README names wrangler's own table");

  const queries = [...readme.matchAll(/```sql\n([\s\S]*?)```/g)].map(m => m[1].replace(/\s+/g, " "));
  assert.ok(queries.some(q => /COUNT\(/.test(q) && /FROM install_day/.test(q) && /GROUP BY day\b/.test(q)), "a query for daily installs");
  assert.ok(queries.some(q => /SUM\(input\)/.test(q) && /SUM\(output\)/.test(q) && /FROM usage_day/.test(q) && /GROUP BY day, model\b/.test(q)),
    "a query for tokens per model per day");
  for (const q of queries) assert.doesNotThrow(() => s.run(q), q);   // each runs on the real schema
});
