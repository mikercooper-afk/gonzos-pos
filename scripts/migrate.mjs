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
// 6. public.schema_migrations is the plain table the migrator takes it for
//    (review 9, R9-1): an ordinary permanent table, the same one the run
//    started with, with no row level security, rule or trigger, name as its
//    primary key, and no table that inherits from it or that it inherits from
//    (review 10, R10-1). The record and the list of applied files are read
//    with ONLY, so a child's rows are never read as records. And it is all of
//    what the migrator made and hangs on nothing else (review 11, R11-1 and
//    R11-2): a table of no type (pg_class.reloftype is 0); exactly the live
//    columns name, checksum, applied_at, in that order, of pg_catalog's text,
//    text and timestamptz, with no type modifier, the default collation and
//    not null; and no pg_depend row from the table or a column of it to
//    anything but the schema public. A table or column that hangs on a
//    temporary type is dropped when the session that made the type ends, and
//    a column of another type can show the session that reads it back a name
//    no other reader sees. Checked at every start before the list of applied files
//    is read from it; before each file, where it must also be owned by the
//    migrating role; inside the file's transaction after the record is read
//    back; and after the commit. A record read back by the session that wrote
//    it proves only what that session sees: row level security or a view can
//    show it to the migrator and to no one else.
//
// Every word the migrator prints about a file (applied, not applied, recorded,
// not recorded, committed) is read from the database first (review 8).
//
// What this does not claim:
// - Checks 3 to 5 were written against the routes reviews 7 and 8 found (COMMIT
//   in a file, also followed by an error; work deferred to commit; a hostile
//   operator on the search_path; a function in pg_catalog; a rule or trigger
//   on public.schema_migrations), and check 6 against the two review 9 found
//   (row level security; a view in its place), the one review 10 found (a
//   temporary inheritance child) and the three review 11 found (a typed table
//   of a temporary type; a column of a temporary domain; a column of an enum
//   with its own cast to text). Whether other routes exist is
//   for a reviewer to say; see docs/quality/defects.json.
// - Check 6 does not look at: column defaults (the migrator gives name and
//   checksum itself; applied_at is filled by its default), check constraints,
//   indexes other than the primary key, dropped columns, storage settings,
//   comments, or what the objects that belong to the table (its indexes,
//   constraints and defaults) depend on in their turn. Losing one of those
//   makes a later insert fail or changes nothing; it does not take a record.
// - Check 6 looks at the table, not at its rows. A file that deletes or changes
//   the records of earlier files is not detected here; the next run then fails
//   on a missing or changed record.
// - A file can leave something behind that acts later, long after the migrator
//   has exited 0 with nothing open: for example a SECURITY DEFINER trigger on
//   any table that grants EXECUTE to PUBLIC when another role next writes to
//   that table (review 8, R8-4). No check made while the migrator runs can see
//   that. Only the next start reports it (check 0), so what a file does is
//   still for a person to review before it is applied.
// - A session lost after a file's commit is reported as an applied file whose
//   record could not be read (review 10, R10-4). A session lost before the
//   commit is reported as the connection error alone; PostgreSQL rolls such a
//   transaction back, but the migrator does not reconnect to say so.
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
// ONLY: without it the select also reads every table that inherits from this
// one, and a temporary child is read by the session that made it and by no
// other (review 10, R10-1).
const RECORD = `select m.checksum::pg_catalog.text as checksum from only public.schema_migrations m where m.name ${EQ} $1::pg_catalog.text`;
// What public.schema_migrations is, from the catalog (check 6). No row when
// nothing of that name exists.
const STRUCTURE = `
  select c.oid::pg_catalog.text as oid, c.relkind::pg_catalog.text as kind, c.relpersistence::pg_catalog.text as persistence,
    r.rolname::pg_catalog.text as owner, current_user::pg_catalog.text as me, c.relrowsecurity as rls,
    (select pg_catalog.count(*) from pg_catalog.pg_rewrite w where w.ev_class ${EQ} c.oid)::pg_catalog.int4 as rules,
    (select pg_catalog.count(*) from pg_catalog.pg_trigger t where t.tgrelid ${EQ} c.oid)::pg_catalog.int4 as triggers,
    (select pg_catalog.count(*) from pg_catalog.pg_inherits h where h.inhparent ${EQ} c.oid)::pg_catalog.int4 as children,
    (select pg_catalog.count(*) from pg_catalog.pg_inherits h where h.inhrelid ${EQ} c.oid)::pg_catalog.int4 as parents,
    c.reloftype ${EQ} 0::pg_catalog.oid as untyped, (select i.identity from pg_catalog.pg_identify_object('pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, c.reloftype, 0::pg_catalog.int4) i) as oftype,
    -- One entry for each live column, in column order: what is compared, and
    -- the same in words for the message. A type that is not PostgreSQL's own
    -- is named with its schema (pg_temp for a temporary one): format_type
    -- leaves the schema out for a type on the search_path, and the session's
    -- temporary schema is always searched for types.
    (select pg_catalog.array_agg(pg_catalog.format('%s:%s:%s:%s:%s'::pg_catalog.text, a.attname, a.atttypid, a.atttypmod, a.attcollation, a.attnotnull) order by a.attnum)
     from pg_catalog.pg_attribute a
     where a.attrelid ${EQ} c.oid and a.attnum operator(pg_catalog.>) 0::pg_catalog.int2 and not a.attisdropped)::pg_catalog.text[] as columns,
    (select pg_catalog.array_agg(pg_catalog.format('%s %s%s%s'::pg_catalog.text, a.attname,
              case when a.atttypid operator(pg_catalog.<) 16384::pg_catalog.oid then pg_catalog.format_type(a.atttypid, a.atttypmod)
                   else (select i.identity from pg_catalog.pg_identify_object('pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, a.atttypid, 0::pg_catalog.int4) i) end,
              coalesce((select pg_catalog.format(' collate %I'::pg_catalog.text, l.collname) from pg_catalog.pg_collation l
                        where l.oid ${EQ} a.attcollation and l.collname operator(pg_catalog.<>) 'default'::pg_catalog.name), ''::pg_catalog.text),
              case when a.attnotnull then ' not null'::pg_catalog.text else ''::pg_catalog.text end) order by a.attnum)
     from pg_catalog.pg_attribute a
     where a.attrelid ${EQ} c.oid and a.attnum operator(pg_catalog.>) 0::pg_catalog.int2 and not a.attisdropped)::pg_catalog.text[] as columns_found,
    -- Everything the table or one of its columns depends on, other than the
    -- schema it is in. PostgreSQL's own types and collations leave no row here.
    -- A table it inherits from is already counted as a parent above and is
    -- not said twice.
    (select pg_catalog.array_agg(pg_catalog.format('%s %s'::pg_catalog.text, i.type, i.identity))
     from pg_catalog.pg_depend d, pg_catalog.pg_identify_object(d.refclassid, d.refobjid, d.refobjsubid) i
     where d.classid ${EQ} 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid and d.objid ${EQ} c.oid
       and not (d.objsubid ${EQ} 0::pg_catalog.int4 and d.refclassid ${EQ} 'pg_catalog.pg_namespace'::pg_catalog.regclass::pg_catalog.oid
                and d.refobjid ${EQ} c.relnamespace)
       and not (d.objsubid ${EQ} 0::pg_catalog.int4 and d.refclassid ${EQ} 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid
                and exists (select 1 from pg_catalog.pg_inherits h where h.inhrelid ${EQ} c.oid and h.inhparent ${EQ} d.refobjid)))::pg_catalog.text[] as depends,
    exists (select 1 from pg_catalog.pg_index i
            where i.indrelid ${EQ} c.oid and i.indisprimary and i.indnatts ${EQ} 1::pg_catalog.int2
              and i.indkey[0] ${EQ} (select a.attnum from pg_catalog.pg_attribute a
                                  where a.attrelid ${EQ} c.oid and a.attname ${EQ} 'name'::pg_catalog.name and not a.attisdropped)) as keyed
  from pg_catalog.pg_class c join pg_catalog.pg_roles r on r.oid ${EQ} c.relowner
  where c.oid ${EQ} pg_catalog.to_regclass('public.schema_migrations'::pg_catalog.text)`;
const NOT_PLAIN = "the plain table the migrator keeps its records in";
// The columns as the create table below makes them: name, oid of the type (25
// is pg_catalog.text, 1184 pg_catalog.timestamptz; oids below 16384 are fixed
// by PostgreSQL and no file can make a type under one), type modifier,
// collation (100 is the default collation, 0 none) and not null.
const COLUMNS = ["name:25:-1:100:t", "checksum:25:-1:100:t", "applied_at:1184:-1:0:t"];
const COLUMNS_IN_WORDS = "name text not null, checksum text not null, applied_at timestamp with time zone not null";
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
// Without a listener a session ended by the server is an unhandled error event
// and node exits with a stack trace, whatever the migrator knew by then (review
// 10, R10-4). With one, the query that was running, and every later one, is
// rejected, and the code below says what it can.
client.on("error", () => {});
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
// Check 6: everything about public.schema_migrations that is not as the
// migrator needs it, in words; empty when it is the plain table. oid is the
// table the run started with and owner the migrating role, where known.
const notPlain = (rows, oid, owner) => {
  const t = rows[0];
  if (!t) return ["it does not exist"];
  const found = [];
  if (t.kind !== "r") found.push(`it is not an ordinary table (pg_class.relkind is ${t.kind})`);
  if (t.persistence !== "p") found.push("it is not a permanent table");
  if (oid !== undefined && t.oid !== oid) found.push("it is not the table the migrator started with");
  if (owner !== undefined && t.owner !== owner) found.push(`it is owned by ${t.owner}, not by ${owner}`);
  if (t.rls) found.push("row level security is on");
  if (t.rules > 0) found.push(`it has ${t.rules} rule${t.rules === 1 ? "" : "s"}`);
  if (t.triggers > 0) found.push(`it has ${t.triggers} trigger${t.triggers === 1 ? "" : "s"}`);
  if (!t.keyed) found.push("name is not its primary key");
  // pg_inherits itself, not pg_class.relhassubclass, which stays true after the
  // last child is gone. Children of any session count, temporary ones too.
  if (t.children > 0) found.push(`${t.children} table${t.children === 1 ? " inherits" : "s inherit"} from it`);
  if (t.parents > 0) found.push(`it inherits from ${t.parents} table${t.parents === 1 ? "" : "s"}`);
  // What the table is, in full, not only what it must not have (review 11).
  if (!t.untyped) found.push(`it is a typed table (of ${t.oftype})`);
  const columns = t.columns ?? [];
  if (columns.length !== COLUMNS.length || columns.some((c, i) => c !== COLUMNS[i])) {
    found.push(`its columns are not ${COLUMNS_IN_WORDS}, as the migrator made them (found: ${(t.columns_found ?? []).join(", ") || "none"})`);
  }
  const depends = [...new Set(t.depends ?? [])].sort();
  if (depends.length > 0) found.push(`it depends on ${depends.join(", ")}`);
  return found;
};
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
  // Check 6, at every start: the list of applied files is only read from the
  // plain table. The table found now is the one every later check expects.
  const table = await guarded(STRUCTURE);
  const atStart = notPlain(table);
  if (atStart.length > 0) {
    throw new Error(`nothing applied: public.schema_migrations is not ${NOT_PLAIN} (${atStart.join("; ")}). Inspect the database before migrating`);
  }
  const recordsOid = table[0].oid;
  // ONLY here is defence in depth (review 11, R11-4): the check above has
  // already refused any table that inherits from this one, so no test tells
  // this read with ONLY from the same read without it.
  const done = new Map(
    (await client.query("select name, checksum from only public.schema_migrations")).rows.map((r) => [r.name, r.checksum]),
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
    // Check 6, before the file: the same plain table, owned by the role that
    // is about to migrate. That role is the owner expected after the file too,
    // whatever role the file leaves the session in.
    const before = await guarded(STRUCTURE);
    const me = before[0]?.me;
    const unfit = notPlain(before, recordsOid, me);
    if (unfit.length > 0) {
      throw new Error(`migration ${name} not applied: public.schema_migrations is not ${NOT_PLAIN} (${unfit.join("; ")}). The file was not run`);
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
          // Defence in depth (review 9, R9-3): a file cannot name the savepoint
          // (96 random bits), so a rollback to it that succeeds already means
          // the migrator's transaction. No test tells the two apart.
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
      // Check 6: the record just read back is only a record if the thing it was
      // read from is the plain table every other session reads (review 9, R9-1).
      // Both findings are reported together, so neither hides the other.
      const changed = notPlain((await client.query(STRUCTURE)).rows, recordsOid, me);
      const open = checked ? openToPublic((await client.query(OPEN_TO_PUBLIC)).rows) : [];
      if (changed.length > 0 || open.length > 0) {
        throw new Error(
          `migration ${name} not applied:`
          + (changed.length > 0 ? ` after it, public.schema_migrations is not ${NOT_PLAIN} (${changed.join("; ")}), so a record read back here may not be what a later run or another session reads` : "")
          + (changed.length > 0 && open.length > 0 ? "; and" : "")
          + (open.length > 0 ? ` it would leave ${open.join(", ")} executable by PUBLIC` : "")
          + (changed.length > 0 ? ". The file is rolled back" : ""),
        );
      }
      await client.query("COMMIT");
      committed = true;
    } catch (e) {
      // A second ROLLBACK is harmless where one was already sent above.
      if (!committed) await client.query("ROLLBACK");
      throw e;
    }
    // A trigger can still defer work to the commit itself. That cannot be
    // rolled back any more, so it is reported: a record that is gone, unreadable or changed
    // (review 9, R9-2: the two are told apart, the next run differs), a record
    // table that is no longer plain, or a routine left open (check 0 then
    // stops every later run, and check 6 does the same for the table).
    // The table may not even be readable any more (dropped at the commit).
    // Or the session itself may be gone. Each of the three reads is tried by
    // itself, so that one that fails still leaves "IS applied" and the others
    // to be said (review 10, R10-4).
    let stored = [];
    let unreadable = "";
    try {
      // Work at the commit can leave the session in another role. The reads
      // are about what the next run will find, so they are made as the role
      // this run started as, and so is the next file (review 10, R10-3).
      await client.query("reset role");
      stored = await guarded(RECORD, [name]);
    } catch (e) {
      unreadable = e.message;
    }
    const recorded = isMine(stored, checksum);
    let changed = [];
    let unchecked = "";
    try {
      changed = notPlain(await guarded(STRUCTURE), recordsOid, me);
    } catch (e) {
      unchecked = e.message;
    }
    let open = [];
    let unlisted = "";
    try {
      if (checked) open = openToPublic(await guarded(OPEN_TO_PUBLIC));
    } catch (e) {
      unlisted = e.message;
    }
    if (!recorded || changed.length > 0 || open.length > 0 || unchecked || unlisted) {
      throw new Error(
        `migration ${name} IS applied`
        + (recorded
          ? " and recorded"
          : unreadable
            ? `, but its record cannot be read from public.schema_migrations (${unreadable})`
          : stored.length === 0
            ? ", but its record is NOT in public.schema_migrations, so the next run would try to apply the file again"
            : ", but its record in public.schema_migrations is not the one the migrator wrote (it has another checksum), so the next run will refuse the file as changed")
        + (changed.length > 0 ? `, and public.schema_migrations is no longer ${NOT_PLAIN} (${changed.join("; ")}), so a later run or another session may not read what this one reads` : "")
        + (unchecked ? `, and what public.schema_migrations is could not be read (${unchecked})` : "")
        + (open.length > 0 ? `, and its commit left ${open.join(", ")} executable by PUBLIC` : "")
        + (unlisted ? `, and what is executable by PUBLIC could not be read (${unlisted})` : "")
        + " (work deferred to the commit runs after the checks)."
        + (open.length > 0 ? " Revoke it as the owning role; the migrator refuses to run until then." : "")
        + (recorded && changed.length === 0 && !unchecked && !unlisted ? "" : " Inspect the database before migrating again"),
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
