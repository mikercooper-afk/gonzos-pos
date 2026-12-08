// main: applies db/migrations/*.sql in name order to native PostgreSQL.
// Each file runs in its own transaction. An applied file whose content has
// changed is refused, never re-run.
//
// No function may be left executable by PUBLIC (CLAUDE.md invariant 14). The
// default that withholds EXECUTE is stored by migration 0006, per database,
// for the role that ran it. The checks, from migration 0006 on:
//
// 0. At every start, with or without files to apply: no routine outside
//    PostgreSQL's own is executable by PUBLIC. Otherwise nothing is applied.
// 1. Before each file: the current role owns public.sale. Before the sale table
//    exists there is nothing to own and the files run as the connected role.
// 2. Before each file: the current role holds that default in this database
//    (pg_default_acl). Owning the tables is not the same thing: an ownership
//    transfer does not move the default.
// 3. After the file's SQL: the transaction is still the one the migrator
//    opened. A file that ends it cannot be rolled back; the migrator says so
//    and does not record it.
// 4. Inside the file's transaction, after its record is inserted and deferred
//    triggers have been made to run: check 0 again. Otherwise the file is
//    rolled back.
// 5. After the commit: check 0 again. A failure here is reported as what it
//    is, an applied file that left a routine open, and check 0 stops later runs.
//
// What this does not claim: checks 3 to 5 were written against the routes
// review 7 found (COMMIT in a file, work deferred to commit, a hostile
// operator on the search_path, a function in pg_catalog). Whether other routes
// exist is for a reviewer to say; see docs/quality/defects.json. A file run by
// a superuser can also do harm that no check here looks for.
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
// Everything below that reads the catalog is a guard, so it must not depend on
// the search_path a file or a role setting leaves behind (review 7, R7-3): each
// runs under a pg_catalog-only search_path and names every table, function,
// type and operator with its schema.
const EQ = "operator(pg_catalog.=)";
const OWNS_SALE = `
  select r.rolname::pg_catalog.text as owner, r.rolname ${EQ} current_user as mine, current_user::pg_catalog.text as me
  from pg_catalog.pg_class c join pg_catalog.pg_roles r on r.oid ${EQ} c.relowner
  where c.oid ${EQ} pg_catalog.to_regclass('public.sale'::pg_catalog.text)`;
const HOLDS_DEFAULT = `
  select current_user::pg_catalog.text as me, exists (
    select 1 from pg_catalog.pg_default_acl d
    where d.defaclrole ${EQ} (select r.oid from pg_catalog.pg_roles r where r.rolname ${EQ} current_user)
      and d.defaclnamespace ${EQ} 0::pg_catalog.oid and d.defaclobjtype ${EQ} 'f'::pg_catalog."char"
      and not exists (select 1 from pg_catalog.aclexplode(d.defaclacl) a
                      where a.grantee ${EQ} 0::pg_catalog.oid and a.privilege_type ${EQ} 'EXECUTE'::pg_catalog.text)
  ) as held`;
// Every routine PUBLIC may execute that is not part of PostgreSQL itself.
// System routines are told apart by oid (below 16384, assigned by initdb), not
// by schema name: a superuser can create a function in pg_catalog (R7-4).
// Temporary functions of other live sessions are left out (R7-5): no other
// role can reach that schema and they end with their session. Temporary
// functions of this session, which a file can create, are counted.
const OPEN_TO_PUBLIC = `
  select p.oid::pg_catalog.regprocedure::pg_catalog.text as f
  from pg_catalog.pg_proc p
  where p.oid operator(pg_catalog.>=) 16384::pg_catalog.oid
    and not pg_catalog.pg_is_other_temp_schema(p.pronamespace)
    and exists (select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f'::pg_catalog."char", p.proowner))) a
                where a.grantee ${EQ} 0::pg_catalog.oid and a.privilege_type ${EQ} 'EXECUTE'::pg_catalog.text)`;
const MY_TRANSACTION = "select pg_catalog.pg_current_xact_id_if_assigned()::pg_catalog.text as id";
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
// A guard query outside a file's transaction: its own short transaction with
// the search_path forced.
const guarded = async (sql) => {
  await client.query("BEGIN");
  try {
    await client.query("set local search_path = pg_catalog");
    return (await client.query(sql)).rows;
  } finally {
    await client.query("ROLLBACK");
  }
};
const openToPublic = (rows) => rows.map((r) => r.f).sort();
try {
  await client.query(
    "create table if not exists public.schema_migrations (name text primary key, checksum text not null, applied_at timestamptz not null default now())",
  );
  // One migrator at a time.
  await client.query("select pg_catalog.pg_advisory_lock(7265001)");
  const done = new Map(
    (await client.query("select name, checksum from public.schema_migrations")).rows.map((r) => [r.name, r.checksum]),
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
  // Check 0, at every start, with or without anything to apply.
  if (defaultsStored) {
    const open = openToPublic(await guarded(OPEN_TO_PUBLIC));
    if (open.length > 0) {
      throw new Error(`nothing applied: this database already has ${open.join(", ")} executable by PUBLIC. Revoke it as the owning role before migrating`);
    }
  }
  for (const name of files) {
    const sql = readFileSync(join(dir, name), "utf8").replace(/\r\n/g, "\n");
    const checksum = createHash("sha256").update(sql).digest("hex");
    if (done.has(name)) {
      if (done.get(name) !== checksum) throw new Error(`migration ${name} changed after it was applied`);
      continue;
    }
    const owner = (await guarded(OWNS_SALE))[0];
    if (owner && !owner.mine) {
      throw new Error(`migration ${name} not applied: connected as ${owner.me}, which does not own public.sale (owner is ${owner.owner}). Run migrations as the owning role`);
    }
    if (defaultsStored) {
      const mine = (await guarded(HOLDS_DEFAULT))[0];
      if (!mine.held) {
        throw new Error(`migration ${name} not applied: ${mine.me} has no default privilege in this database that keeps new functions from PUBLIC, so a function it creates would be executable by everyone. Run migrations as the role that ran ${DEFAULTS_FROM}`);
      }
    }
    const checked = defaultsStored || name === DEFAULTS_FROM;
    await client.query("BEGIN");
    // Taking a transaction id now lets the migrator tell, after the file, whether
    // this is still the transaction it opened.
    const mine = (await client.query("select pg_catalog.pg_current_xact_id()::pg_catalog.text as id")).rows[0].id;
    let committed = false;
    try {
      await client.query(sql);
      const now = (await client.query(MY_TRANSACTION)).rows[0].id;
      if (now !== mine) {
        // The file ended the transaction (COMMIT, ROLLBACK, PREPARE TRANSACTION).
        // Nothing here can undo what it committed, so say what is true.
        await client.query("ROLLBACK");
        const open = checked ? openToPublic(await guarded(OPEN_TO_PUBLIC)) : [];
        throw new Error(
          `migration ${name} ended the migrator's transaction (a COMMIT, ROLLBACK or similar inside the file). It is NOT recorded as applied, but whatever it did before that point may be committed and cannot be rolled back here.`
          + (open.length > 0 ? ` Now executable by PUBLIC: ${open.join(", ")}.` : "")
          + " Inspect the database before migrating again; a migration file must not end the transaction",
        );
      }
      await client.query("set local search_path = pg_catalog");
      // The record goes in before the check, so a trigger on it cannot act after the check.
      await client.query("insert into public.schema_migrations (name, checksum) values ($1, $2)", [name, checksum]);
      if (checked) {
        // Deferred triggers run now, inside the check, not at commit after it.
        await client.query("set constraints all immediate");
        const open = openToPublic((await client.query(OPEN_TO_PUBLIC)).rows);
        if (open.length > 0) {
          throw new Error(`migration ${name} not applied: it would leave ${open.join(", ")} executable by PUBLIC`);
        }
      }
      await client.query("COMMIT");
      committed = true;
    } catch (e) {
      if (!committed) await client.query("ROLLBACK");
      throw e;
    }
    applied += 1;
    if (name === DEFAULTS_FROM) defaultsStored = true;
    if (checked) {
      // A trigger can still defer work to the commit itself. That cannot be
      // rolled back any more, so it is reported, and check 0 stops every later run.
      const open = openToPublic(await guarded(OPEN_TO_PUBLIC));
      if (open.length > 0) {
        throw new Error(`migration ${name} IS applied and recorded, and its commit left ${open.join(", ")} executable by PUBLIC (work deferred to the commit runs after the check). Revoke it as the owning role; the migrator refuses to run until then`);
      }
    }
  }
  console.log(`migrate: ${applied} applied, ${done.size} already in place`);
} catch (e) {
  console.error(`migrate: ${e.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
