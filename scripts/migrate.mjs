// main: applies db/migrations/*.sql in name order to native PostgreSQL.
// Each file runs in its own transaction. An applied file whose content has
// changed is refused, never re-run.
//
// No function may be left executable by PUBLIC (CLAUDE.md invariant 14). The
// default that withholds EXECUTE is stored by migration 0006, per database,
// for the role that ran it. Three checks, repeated for every unapplied file:
//
// 1. Before the file: the current role owns public.sale. Before the sale table
//    exists there is nothing to own and the files run as the connected role.
// 2. Before the file, once migration 0006 is applied: the current role holds
//    that default in this database (pg_default_acl). Owning the tables is not
//    the same thing: an ownership transfer does not move the default.
// 3. Inside the file's transaction, after its SQL, from migration 0006 on: no
//    function outside the system schemas is executable by PUBLIC, whoever
//    created it. Otherwise the file is rolled back. This is the outcome
//    itself; checks 1 and 2 are the earlier, clearer refusals.
//
// MIGRATIONS_DIR points the migrator at another directory. It exists for
// tests/migrator.db.test.ts and mutation runs; deployments leave it unset.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const dir = process.env.MIGRATIONS_DIR || join(import.meta.dirname, "..", "db", "migrations");
const url = process.env.MIGRATION_DATABASE_URL;
// The migration that stores the default. Applied files are never renamed.
const DEFAULTS_FROM = "0006_default_privileges.sql";
const HOLDS_DEFAULT = `
  select current_user as me, exists (
    select 1 from pg_catalog.pg_default_acl d
    where d.defaclrole = (select r.oid from pg_catalog.pg_roles r where r.rolname = current_user)
      and d.defaclnamespace = 0 and d.defaclobjtype = 'f'
      and not exists (select 1 from pg_catalog.aclexplode(d.defaclacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')
  ) as held`;
const OPEN_TO_PUBLIC = `
  select p.oid::pg_catalog.regprocedure::text as f
  from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
    and exists (select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                where a.grantee = 0 and a.privilege_type = 'EXECUTE')
  order by 1`;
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
    if (!files.includes(name)) throw new Error(`applied migration ${name} is missing from ${dir}`);
  }
  const lastApplied = [...done.keys()].sort().at(-1);
  for (const name of files) {
    if (!done.has(name) && lastApplied && name < lastApplied) throw new Error(`migration ${name} sorts before ${lastApplied}, which is already applied`);
  }
  let defaultsStored = done.has(DEFAULTS_FROM);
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
    if (defaultsStored) {
      const mine = (await client.query(HOLDS_DEFAULT)).rows[0];
      if (!mine.held) {
        throw new Error(`migration ${name} not applied: ${mine.me} has no default privilege in this database that keeps new functions from PUBLIC, so a function it creates would be executable by everyone. Run migrations as the role that ran ${DEFAULTS_FROM}`);
      }
    }
    await client.query("BEGIN");
    try {
      await client.query(sql);
      if (defaultsStored || name === DEFAULTS_FROM) {
        const open = (await client.query(OPEN_TO_PUBLIC)).rows.map((r) => r.f);
        if (open.length > 0) {
          throw new Error(`migration ${name} not applied: it would leave ${open.join(", ")} executable by PUBLIC`);
        }
      }
      await client.query("insert into schema_migrations (name, checksum) values ($1, $2)", [name, checksum]);
      await client.query("COMMIT");
      applied += 1;
      if (name === DEFAULTS_FROM) defaultsStored = true;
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
