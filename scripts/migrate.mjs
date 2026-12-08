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
// 3. After the file's SQL, and also when the file fails: the transaction is
//    still the one the migrator opened. A file that ends it cannot be rolled
//    back; the migrator says so, reads public.schema_migrations to say whether
//    a record is there, and does not record it itself.
// 4. Inside the file's transaction, after its record is inserted and deferred
//    triggers have been made to run: the record is read back (exactly this
//    name and checksum), then check 0 again. Otherwise the file is rolled back.
// 5. After the commit: the record is read back once more, and check 0 again.
//    A failure here is reported as what it is, an applied file with no record
//    or with a routine left open. Check 0 stops later runs while a routine is
//    open.
//
// Every word the migrator prints about a file (applied, not applied, recorded,
// not recorded, committed) is read from the database first (review 8).
//
// What this does not claim:
// - Checks 3 to 5 were written against the routes reviews 7 and 8 found (COMMIT
//   in a file, also followed by an error; work deferred to commit; a hostile
//   operator on the search_path; a function in pg_catalog; a rule or trigger
//   on public.schema_migrations). Whether other routes exist is for a reviewer
//   to say; see docs/quality/defects.json.
// - A file can leave something behind that acts later, long after the migrator
//   has exited 0 with nothing open: for example a SECURITY DEFINER trigger on
//   any table that grants EXECUTE to PUBLIC when another role next writes to
//   that table (review 8, R8-4). No check made while the migrator runs can see
//   that. Only the next start reports it (check 0), so what a file does is
//   still for a person to review before it is applied.
// - A file run by a superuser can also do harm that no check here looks for.
//
// MIGRATIONS_DIR points the migrator at another directory. It exists for
// tests/migrator.db.test.ts and mutation runs; deployments leave it unset.
import { createHash, randomBytes } from "node:crypto";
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
// What became of a transaction id: committed, aborted or in progress.
const FATE = "select pg_catalog.pg_xact_status($1::pg_catalog.xid8) as fate";
// The record of one file, as stored.
const RECORD = `select m.checksum::pg_catalog.text as checksum from public.schema_migrations m where m.name ${EQ} $1::pg_catalog.text`;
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
const guarded = async (sql, params = []) => {
  await client.query("BEGIN");
  try {
    await client.query("set local search_path = pg_catalog");
    return (await client.query(sql, params)).rows;
  } finally {
    await client.query("ROLLBACK");
  }
};
const openToPublic = (rows) => rows.map((r) => r.f).sort();
// True only when the table holds exactly one record of this file with the
// checksum the migrator computed.
const isMine = (rows, checksum) => rows.length === 1 && rows[0].checksum === checksum;
// For a file that ended the migrator's transaction: what is true now, read
// from the database, in words. Nothing here is assumed from what the migrator
// did or did not do itself.
const aftermath = async (name, checksum, checked) => {
  const rows = await guarded(RECORD, [name]);
  const open = checked ? openToPublic(await guarded(OPEN_TO_PUBLIC)) : [];
  return (rows.length === 0
    ? " It is NOT recorded as applied,"
    : ` A record for it IS in public.schema_migrations, not written by the migrator${isMine(rows, checksum) ? "" : " (with another checksum, so the next run will refuse the file as changed)"},`)
    + (rows.length === 0 ? " but" : " and")
    + " whatever it did before that point may be committed and cannot be rolled back here."
    + (open.length > 0 ? ` Now executable by PUBLIC: ${open.join(", ")}.` : "")
    + " Inspect the database before migrating again; a migration file must not end the transaction";
};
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
    // A savepoint under a name the file cannot know. If the file fails, rolling
    // back to it makes the transaction readable again, so the same question
    // can be asked on the error path (review 8, R8-2).
    const savepoint = `migrator_${randomBytes(12).toString("hex")}`;
    await client.query(`savepoint ${savepoint}`);
    let committed = false;
    try {
      try {
        await client.query(sql);
      } catch (e) {
        // Was this failure inside the migrator's own transaction? Only then
        // does the rollback below undo everything the file did.
        let stillMine = false;
        try {
          await client.query(`rollback to savepoint ${savepoint}`);
          stillMine = (await client.query(MY_TRANSACTION)).rows[0].id === mine;
        } catch {
          // No such savepoint, or no transaction at all: not the migrator's.
        }
        await client.query("ROLLBACK");
        if (stillMine) throw e;
        const fate = (await guarded(FATE, [mine]))[0].fate;
        throw new Error(
          `migration ${name} failed (${e.message}) after it had `
          + (fate === "committed"
            ? "ended the migrator's transaction with a COMMIT inside the file."
            : "ended the transaction the migrator opened: the migrator's transaction was no longer open when the file failed.")
          + await aftermath(name, checksum, checked),
        );
      }
      const now = (await client.query(MY_TRANSACTION)).rows[0].id;
      if (now !== mine) {
        // The file ended the transaction (COMMIT, ROLLBACK, PREPARE TRANSACTION).
        // Nothing here can undo what it committed, so say what is true.
        await client.query("ROLLBACK");
        throw new Error(
          `migration ${name} ended the migrator's transaction (a COMMIT, ROLLBACK or similar inside the file).`
          + await aftermath(name, checksum, checked),
        );
      }
      await client.query("set local search_path = pg_catalog");
      // The record goes in before the checks, so a trigger on it cannot act after them.
      await client.query("insert into public.schema_migrations (name, checksum) values ($1, $2)", [name, checksum]);
      // Deferred triggers run now, inside the checks, not at commit after them.
      await client.query("set constraints all immediate");
      // A rule or trigger on the table can swallow or change the insert without
      // an error, so the record is read back, not assumed (review 8, R8-1).
      if (!isMine((await client.query(RECORD, [name])).rows, checksum)) {
        throw new Error(`migration ${name} not applied: its record was not stored in public.schema_migrations as the migrator wrote it (a rule or trigger on that table can do this). The file is rolled back`);
      }
      if (checked) {
        const open = openToPublic((await client.query(OPEN_TO_PUBLIC)).rows);
        if (open.length > 0) {
          throw new Error(`migration ${name} not applied: it would leave ${open.join(", ")} executable by PUBLIC`);
        }
      }
      await client.query("COMMIT");
      committed = true;
    } catch (e) {
      // A second ROLLBACK is harmless where one was already sent above.
      if (!committed) await client.query("ROLLBACK");
      throw e;
    }
    // A trigger can still defer work to the commit itself. That cannot be
    // rolled back any more, so it is reported: a record that is gone, or a
    // routine left open (check 0 then stops every later run).
    const recorded = isMine(await guarded(RECORD, [name]), checksum);
    const open = checked ? openToPublic(await guarded(OPEN_TO_PUBLIC)) : [];
    if (!recorded || open.length > 0) {
      throw new Error(
        `migration ${name} IS applied`
        + (recorded ? " and recorded" : ", but its record is NOT in public.schema_migrations as the migrator wrote it, so the next run would try to apply the file again")
        + (open.length > 0 ? `, and its commit left ${open.join(", ")} executable by PUBLIC` : "")
        + " (work deferred to the commit runs after the checks)."
        + (open.length > 0 ? " Revoke it as the owning role; the migrator refuses to run until then." : "")
        + (recorded ? "" : " Inspect the database before migrating again"),
      );
    }
    applied += 1;
    if (name === DEFAULTS_FROM) defaultsStored = true;
  }
  console.log(`migrate: ${applied} applied, ${done.size} already in place`);
} catch (e) {
  console.error(`migrate: ${e.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
