// main: applies db/migrations/*.sql in name order to native PostgreSQL.
// Each file runs in its own transaction. An applied file whose content has
// changed is refused, never re-run.
//
// Every file is applied as the role that owns public.sale, or not at all: the
// default that keeps new functions from PUBLIC (migration 0006) is stored for
// that role only, so a function created by anyone else would be executable by
// everyone. The check is repeated before each file. Before the sale table
// exists there is nothing to own and the files run as the connected role.
//
// MIGRATIONS_DIR points the migrator at another directory. It exists for
// tests/migrator.db.test.ts; deployments leave it unset.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const dir = process.env.MIGRATIONS_DIR || join(import.meta.dirname, "..", "db", "migrations");
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error("migrate: MIGRATION_DATABASE_URL is not set");
  process.exit(2);
}

const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
} catch (e) {
  console.error(`migrate: cannot connect to the database (${e.code ?? "error"})`);
  process.exit(1);
}
let applied = 0;
try {
  await client.query(
    "create table if not exists schema_migrations (name text primary key, checksum text not null, applied_at timestamptz not null default now())",
  );
  // One migrator at a time.
  await client.query("select pg_advisory_lock(7265001)");
  const done = new Map(
    (await client.query("select name, checksum from schema_migrations")).rows.map((r) => [r.name, r.checksum]),
  );
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const name of done.keys()) {
    if (!files.includes(name)) throw new Error(`applied migration ${name} is missing from db/migrations`);
  }
  const lastApplied = [...done.keys()].sort().at(-1);
  for (const name of files) {
    if (!done.has(name) && lastApplied && name < lastApplied) throw new Error(`migration ${name} sorts before ${lastApplied}, which is already applied`);
  }
  for (const name of files) {
    const sql = readFileSync(join(dir, name), "utf8").replace(/\r\n/g, "\n");
    const checksum = createHash("sha256").update(sql).digest("hex");
    if (done.has(name)) {
      if (done.get(name) !== checksum) throw new Error(`migration ${name} changed after it was applied`);
      continue;
    }
    const owner = (await client.query(
      "select r.rolname as owner, r.rolname = current_user as mine, current_user as me from pg_catalog.pg_class c join pg_catalog.pg_roles r on r.oid = c.relowner where c.oid = pg_catalog.to_regclass('public.sale')",
    )).rows[0];
    if (owner && !owner.mine) {
      throw new Error(`migration ${name} not applied: connected as ${owner.me}, which does not own public.sale (owner is ${owner.owner}). Run migrations as the owning role`);
    }
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("insert into schema_migrations (name, checksum) values ($1, $2)", [name, checksum]);
      await client.query("COMMIT");
      applied += 1;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    }
  }
  console.log(`migrate: ${applied} applied, ${done.size} already in place`);
} catch (e) {
  console.error(`migrate: ${e.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
