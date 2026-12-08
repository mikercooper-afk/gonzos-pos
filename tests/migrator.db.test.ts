// The migrator's guards (reviews 5, 6, 7 and 8, 8 December 2026).
//
// The default that keeps new functions from PUBLIC (migration 0006) is stored
// per database for the role that ran it. Review 5 (F2): a file run by another
// role would create functions everyone can execute, so the migrator refuses a
// file unless it is connected as the owner of public.sale. Review 6 (R6-1,
// R6-2): ownership is a stand-in. After an ownership transfer the new owner
// passes that check and has no default, and a file can switch role by itself.
// So from migration 0006 on the migrator also requires the default of the
// current role before a file, and inside the file's transaction refuses to
// commit while any function outside the system schemas is executable by PUBLIC.
// Review 7 (R7-1 to R7-6): that check could be passed by a file that ends the
// transaction, defers a grant to the commit, or leaves a hostile operator on
// the search_path, and it told system functions apart by schema name. Each
// route is reproduced below. Review 8 (R8-1 to R8-3): the routes were closed
// but the migrator's own words could be untrue: "applied" with no record
// stored, "not recorded" with the record there, and a file that committed and
// then failed reported only as the failure. Those are at the end of this file,
// with the two operator tests that run 10's paired mutants showed were missing.
//
// Every test builds its own scratch database, so the tests do not depend on
// each other or on their order.
//
// Runs scripts/migrate.mjs as a child process against its own scratch
// databases. MIGRATION_DATABASE_URL must be a superuser here: the tests create
// roles and databases, reassign ownership, and use that connection as the
// superuser that does not own the tables. Every role this file creates is a
// plain login with no attributes, with rights only inside the scratch
// databases. If the run is killed hard those roles, the zz_migrator databases
// and a temp directory are left behind; none of them is privileged.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const adminUrl = process.env.MIGRATION_DATABASE_URL ?? "";
const tag = randomBytes(6).toString("hex");
const ownerRole = `zz_owner_${tag}`;
const otherRole = `zz_other_${tag}`;
const memberRole = `zz_member_${tag}`;
const password = randomBytes(12).toString("hex");
const repoMigrations = join(import.meta.dirname, "..", "db", "migrations");
const script = join(import.meta.dirname, "..", "scripts", "migrate.mjs");
const fileCount = readdirSync(repoMigrations).filter((f) => f.endsWith(".sql")).length;
// Below the vitest test timeout (20 s, vitest.config.ts), so a hung migrator is
// reported as a hung migrator and not as a test that ran out of time.
const CHILD_TIMEOUT_MS = 15_000;

const databases: string[] = [];
const directories: string[] = [];

const urlFor = (db: string, user?: string, role?: string): string => {
  const u = new URL(adminUrl);
  u.pathname = `/${db}`;
  if (user) { u.username = user; u.password = password; }
  if (role) u.searchParams.set("options", `-c role=${role}`);
  return u.toString();
};
type Run = { code: number; out: string; err: string };
const migrate = (url: string, dir?: string): Promise<Run> => new Promise((resolve, reject) => {
  const env: NodeJS.ProcessEnv = { ...process.env, MIGRATION_DATABASE_URL: url };
  delete env.MIGRATIONS_DIR;
  if (dir) env.MIGRATIONS_DIR = dir;
  execFile(process.execPath, [script], { env, timeout: CHILD_TIMEOUT_MS, killSignal: "SIGKILL" }, (error, stdout, stderr) => {
    if (error?.killed) {
      reject(new Error(`the migrator did not finish within ${CHILD_TIMEOUT_MS} ms and was killed`));
      return;
    }
    resolve({
      code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
      out: stdout, err: stderr,
    });
  });
});
const query = async (url: string, sql: string, params: unknown[] = []): Promise<pg.QueryResult> => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await c.query(sql, params); } finally { await c.end(); }
};
const applied = async (db: string): Promise<string[]> =>
  (await query(urlFor(db), "select name from public.schema_migrations order by 1")).rows.map((r) => r.name as string);
const functionExists = async (db: string, name: string): Promise<boolean> =>
  (await query(urlFor(db), "select count(*)::int as n from pg_proc where proname = $1", [name])).rows[0].n > 0;
const tableExists = async (db: string, name: string): Promise<boolean> =>
  (await query(urlFor(db), "select count(*)::int as n from pg_class where relname = $1 and relkind = 'r'", [name])).rows[0].n > 0;
// Every function outside the system schemas that PUBLIC may execute, read from the ACL itself.
const openToEveryone = async (db: string): Promise<string[]> =>
  (await query(urlFor(db), `
    select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE')
    order by 1`)).rows.map((r) => r.f as string);

const probe = (name: string): string =>
  `create function public.${name}() returns int language sql set search_path = pg_catalog, public, pg_temp as 'select 1';\n`;

// A scratch database owned and fully migrated by ownerRole, and a private copy
// of the migrations to add files to. otherRole can do everything a migration
// needs in it, so only the migrator's own checks stand in its way.
const empty = async (owner: string): Promise<{ db: string; dir: string }> => {
  const db = `zz_migrator_${tag}_${databases.length}`;
  databases.push(db);
  await query(adminUrl, `create database ${db} owner ${owner}`);
  const dir = mkdtempSync(join(tmpdir(), "gonzos-migrations-"));
  directories.push(dir);
  cpSync(repoMigrations, dir, { recursive: true });
  return { db, dir };
};
const scratch = async (): Promise<{ db: string; dir: string }> => {
  const { db, dir } = await empty(ownerRole);
  const r = await migrate(urlFor(db, ownerRole));
  expect([r.code, r.out.trim(), r.err]).toEqual([0, `migrate: ${fileCount} applied, 0 already in place`, ""]);
  await query(urlFor(db), `grant create, usage on schema public to ${otherRole}`);
  await query(urlFor(db), `grant all on public.schema_migrations to ${otherRole}`);
  return { db, dir };
};

beforeAll(async () => {
  for (const role of [ownerRole, otherRole, memberRole]) {
    await query(adminUrl, `create role ${role} login password '${password}'`);
  }
  await query(adminUrl, `grant ${ownerRole} to ${memberRole}`);
  await query(adminUrl, `grant ${otherRole} to ${ownerRole}`);
});
// Dropping some forty databases takes longer than vitest's default hook timeout
// (10 s) when several copies of this file run at once, as in a mutation pass.
// Measured in run 11: four copies at once, two hooks cut off at 10 s, one
// database and six roles left behind (review 8, R8-6). So the hook gets its own
// generous timeout and one connection for all the drops.
const CLEANUP_TIMEOUT_MS = 180_000;
afterAll(async () => {
  for (const dir of directories) rmSync(dir, { recursive: true, force: true });
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    for (const db of databases) await c.query(`drop database if exists ${db} with (force)`);
    for (const role of [memberRole, ownerRole, otherRole]) await c.query(`drop role if exists ${role}`);
  } finally {
    await c.end();
  }
}, CLEANUP_TIMEOUT_MS);

describe("the migrator only applies files as the role that owns the sale tables", () => {
  test("an empty database is migrated in full by a role that is not a superuser, and it holds the default", async () => {
    const { db } = await scratch();
    expect((await applied(db)).length).toBe(fileCount);
    expect(await openToEveryone(db)).toEqual([]);
    const acl = (await query(urlFor(db), "select defaclrole::regrole::text as role, defaclnamespace::int as ns, defaclobjtype as t from pg_default_acl")).rows;
    expect(acl).toEqual([{ role: ownerRole, ns: 0, t: "f" }]);
  });

  test("no role this file creates is privileged", async () => {
    const rows = (await query(adminUrl,
      "select rolname from pg_roles where rolname = any($1) and (rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)",
      [[ownerRole, otherRole, memberRole]])).rows;
    expect(rows).toEqual([]);
    const made = (await query(adminUrl, "select count(*)::int as n from pg_roles where rolname = any($1)", [[ownerRole, otherRole, memberRole]])).rows[0].n;
    expect(made).toBe(3);
  });

  test("a later file is refused for any other role, even a superuser, and nothing of it is stored", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_late_one"));
    for (const url of [urlFor(db, otherRole), urlFor(db)]) {
      const r = await migrate(url, dir);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/does not own public\.sale/);
      expect(r.err).toContain("9001_probe.sql");
      expect(r.err).not.toContain(password);
      expect(await applied(db)).not.toContain("9001_probe.sql");
      expect(await functionExists(db, "zz_late_one")).toBe(false);
    }
    expect((await query(urlFor(db), "select rolsuper from pg_roles where rolname = current_user")).rows[0].rolsuper).toBe(true);
  });

  test("the check is made before every file, not only the first", async () => {
    const { db, dir } = await scratch();
    // The second new file hands the sale table to the other role, so the role
    // that ran it no longer owns the tables when the third file is reached.
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_late_one"));
    writeFileSync(join(dir, "9002_give_away.sql"), `alter table public.sale owner to ${otherRole};\n`);
    writeFileSync(join(dir, "9003_probe.sql"), probe("zz_late_two"));
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/does not own public\.sale/);
    expect(r.err).toContain("9003_probe.sql");
    const names = await applied(db);
    expect(names).toContain("9001_probe.sql");
    expect(names).toContain("9002_give_away.sql");
    expect(names).not.toContain("9003_probe.sql");
    expect(await functionExists(db, "zz_late_two")).toBe(false);
    // What the owner did create before giving the table away is withheld from PUBLIC.
    const everyone = (await query(urlFor(db), "select has_function_privilege('public', 'public.zz_late_one()', 'execute') as x")).rows[0].x;
    expect(everyone).toBe(false);
  });

  test("with nothing left to apply, a role that owns nothing can still run the migrator as a no-op", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_late_one"));
    writeFileSync(join(dir, "9002_table.sql"), "create table public.zz_plain (n int);\n");
    const first = await migrate(urlFor(db, ownerRole), dir);
    expect([first.code, first.out.trim(), first.err]).toEqual([0, `migrate: 2 applied, ${fileCount} already in place`, ""]);
    const owned = (await query(urlFor(db), "select count(*)::int as n from pg_class where relowner = $1::regrole", [otherRole])).rows[0].n;
    expect(owned).toBe(0);
    const r = await migrate(urlFor(db, otherRole), dir);
    expect([r.code, r.out.trim(), r.err]).toEqual([0, `migrate: 0 applied, ${fileCount + 2} already in place`, ""]);
  });

  test("a missing applied file is reported against the directory that was read", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_late_one"));
    const first = await migrate(urlFor(db, ownerRole), dir);
    expect(first.code).toBe(0);
    rmSync(join(dir, "9001_probe.sql"));
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`applied migration 9001_probe.sql is missing from ${dir}`);
    expect(r.err).not.toContain("db/migrations");
  });
});

describe("the owner check reads public.sale and the current role (review 6, R6-3)", () => {
  test("a sale table of the caller's own, found first on its search_path, does not stand in for public.sale", async () => {
    const { db, dir } = await scratch();
    // otherRole holds the default itself, so with the wrong table looked up
    // nothing else would stop it.
    await query(urlFor(db), `alter default privileges for role ${otherRole} revoke execute on functions from public`);
    await query(urlFor(db), `create schema decoy authorization ${otherRole}`);
    await query(urlFor(db, otherRole), "create table decoy.sale (sale_id int)");
    await query(urlFor(db), `alter role ${otherRole} in database ${db} set search_path = decoy, public`);
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_decoy"));
    const r = await migrate(urlFor(db, otherRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/does not own public\.sale/);
    expect(await applied(db)).not.toContain("9001_probe.sql");
    expect(await functionExists(db, "zz_decoy")).toBe(false);
  });

  test("a member that has taken the owning role is accepted, and what it creates is withheld from PUBLIC", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_as_owner"));
    const r = await migrate(urlFor(db, memberRole, ownerRole), dir);
    expect([r.code, r.out.trim(), r.err]).toEqual([0, `migrate: 1 applied, ${fileCount} already in place`, ""]);
    expect(await functionExists(db, "zz_as_owner")).toBe(true);
    expect(await openToEveryone(db)).toEqual([]);
  });

  test("the owner's own login acting as another role is refused", async () => {
    const { db, dir } = await scratch();
    await query(urlFor(db), `alter default privileges for role ${otherRole} revoke execute on functions from public`);
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_as_other"));
    const r = await migrate(urlFor(db, ownerRole, otherRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/does not own public\.sale/);
    expect(await applied(db)).not.toContain("9001_probe.sql");
    expect(await functionExists(db, "zz_as_other")).toBe(false);
  });
});

describe("after migration 0006 the migrating role must hold the default (review 6, R6-1)", () => {
  test("after reassign owned, the new owner is refused: it owns the tables and has no default", async () => {
    const { db, dir } = await scratch();
    await query(urlFor(db), `reassign owned by ${ownerRole} to ${otherRole}`);
    const owner = (await query(urlFor(db), "select relowner::regrole::text as o from pg_class where oid = 'public.sale'::regclass")).rows[0].o;
    expect(owner).toBe(otherRole);
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_reassigned"));
    const r = await migrate(urlFor(db, otherRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_probe.sql");
    expect(r.err).toContain(otherRole);
    expect(r.err).toMatch(/no default privilege/);
    expect(r.err).not.toContain(password);
    expect(await applied(db)).not.toContain("9001_probe.sql");
    expect(await functionExists(db, "zz_reassigned")).toBe(false);
    expect(await openToEveryone(db)).toEqual([]);
  });

  test("after alter table owner, the same: and a file that creates no function is refused too", async () => {
    const { db, dir } = await scratch();
    await query(urlFor(db), `alter table public.sale owner to ${otherRole}`);
    writeFileSync(join(dir, "9001_table.sql"), "create table public.zz_plain (n int);\n");
    const r = await migrate(urlFor(db, otherRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_table.sql");
    expect(r.err).toMatch(/no default privilege/);
    expect(await applied(db)).not.toContain("9001_table.sql");
    expect(await tableExists(db, "zz_plain")).toBe(false);
  });

  test("a default that has been granted back to PUBLIC is no default", async () => {
    const { db, dir } = await scratch();
    await query(urlFor(db), `alter default privileges for role ${ownerRole} grant execute on functions to public`);
    writeFileSync(join(dir, "9001_table.sql"), "create table public.zz_plain (n int);\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no default privilege/);
    expect(await tableExists(db, "zz_plain")).toBe(false);
  });

  test("an entry for the role that still lets PUBLIC execute is no default either", async () => {
    const { db, dir } = await scratch();
    // Granting to one more role keeps an entry in pg_default_acl; granting back to PUBLIC puts PUBLIC in it.
    await query(urlFor(db), `alter default privileges for role ${ownerRole} grant execute on functions to ${memberRole}`);
    await query(urlFor(db), `alter default privileges for role ${ownerRole} grant execute on functions to public`);
    const acl = (await query(urlFor(db), "select defaclacl::text as acl from pg_default_acl where defaclrole = $1::regrole and defaclnamespace = 0 and defaclobjtype = 'f'", [ownerRole])).rows;
    expect(acl.length).toBe(1);
    expect(acl[0].acl).toMatch(/[{,]=X\//);
    writeFileSync(join(dir, "9001_table.sql"), "create table public.zz_plain (n int);\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no default privilege/);
    expect(await tableExists(db, "zz_plain")).toBe(false);
  });

  test("the default of some other role, or for some other kind of object, does not count", async () => {
    const { db, dir } = await scratch();
    await query(urlFor(db), `alter table public.sale owner to ${otherRole}`);
    // otherRole gets a default for tables and a per-schema one for functions; neither is the one that matters.
    await query(urlFor(db), `alter default privileges for role ${otherRole} revoke all on tables from ${otherRole}`);
    await query(urlFor(db), `alter default privileges for role ${otherRole} in schema public grant execute on functions to ${memberRole}`);
    writeFileSync(join(dir, "9001_table.sql"), "create table public.zz_plain (n int);\n");
    const r = await migrate(urlFor(db, otherRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no default privilege/);
    expect(await tableExists(db, "zz_plain")).toBe(false);
  });
});

describe("no file commits while a function is executable by PUBLIC (review 6, R6-2)", () => {
  test("a file that switches role, creates a function and switches back is rolled back", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_switch.sql"),
      `create table public.zz_before (n int);\nset role ${otherRole};\n${probe("zz_switched")}reset role;\n`);
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_switch.sql");
    expect(r.err).toMatch(/executable by PUBLIC/);
    expect(r.err).toContain("zz_switched()");
    expect(await applied(db)).not.toContain("9001_switch.sql");
    expect(await functionExists(db, "zz_switched")).toBe(false);
    expect(await tableExists(db, "zz_before")).toBe(false);
    expect(await openToEveryone(db)).toEqual([]);
  });

  test("a file that grants EXECUTE to PUBLIC outright is rolled back, in any schema", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_grant.sql"),
      "create schema zz_side;\ncreate function zz_side.zz_granted() returns int language sql set search_path = pg_catalog, pg_temp as 'select 1';\ngrant execute on function zz_side.zz_granted() to public;\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_grant.sql");
    expect(r.err).toMatch(/executable by PUBLIC/);
    expect(r.err).toContain("zz_side.zz_granted()");
    expect(await functionExists(db, "zz_granted")).toBe(false);
  });

  test("the files after a refused one are not applied, and a clean file still is", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_clean.sql"), probe("zz_clean"));
    writeFileSync(join(dir, "9002_switch.sql"), `set role ${otherRole};\n${probe("zz_switched")}reset role;\n`);
    writeFileSync(join(dir, "9003_clean.sql"), probe("zz_never"));
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9002_switch.sql");
    const names = await applied(db);
    expect(names).toContain("9001_clean.sql");
    expect(names).not.toContain("9002_switch.sql");
    expect(names).not.toContain("9003_clean.sql");
    expect(await functionExists(db, "zz_clean")).toBe(true);
    expect(await functionExists(db, "zz_never")).toBe(false);
    expect(await openToEveryone(db)).toEqual([]);
  });

  test("the checks begin in the same run that applies migration 0006", async () => {
    const { db, dir } = await empty(ownerRole);
    writeFileSync(join(dir, "9001_open.sql"), `${probe("zz_same_run")}grant execute on function public.zz_same_run() to public;\n`);
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_open.sql");
    expect(r.err).toMatch(/executable by PUBLIC/);
    expect((await applied(db)).length).toBe(fileCount);
    expect(await functionExists(db, "zz_same_run")).toBe(false);
  });

  test("migration 0006 itself is held to it: a function left open by an earlier file stops it", async () => {
    // Every migration but 0006, then a function left open before 0006 runs.
    const { db, dir } = await empty(ownerRole);
    const sixth = "0006_default_privileges.sql";
    // Kept in a directory of its own that afterAll removes, whatever happens here.
    const aside = mkdtempSync(join(tmpdir(), "gonzos-held-"));
    directories.push(aside);
    cpSync(join(dir, sixth), join(aside, sixth));
    rmSync(join(dir, sixth));
    writeFileSync(join(dir, "0005a_open.sql"), probe("zz_left_open"));
    const withoutSixth = fileCount - 1;
    const first = await migrate(urlFor(db, ownerRole), dir);
    expect([first.code, first.out.trim()]).toEqual([0, `migrate: ${withoutSixth + 1} applied, 0 already in place`]);
    expect((await applied(db)).length).toBe(withoutSixth + 1);
    expect(await openToEveryone(db)).toEqual(["zz_left_open()"]);
    cpSync(join(aside, sixth), join(dir, sixth));
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain(sixth);
    expect(r.err).toMatch(/executable by PUBLIC/);
    expect(r.err).toContain("zz_left_open()");
    expect(await applied(db)).not.toContain(sixth);
  });
});

const grantTo = (name: string): string => `grant execute on function public.${name}() to public;\n`;
// Tried as PUBLIC would: a login with no rights of its own beyond the schema.
const callableByOther = async (db: string, call: string): Promise<boolean> => {
  try { await query(urlFor(db, otherRole), `select ${call}`); return true; } catch { return false; }
};

describe("a file that ends the migrator's transaction is reported for what it is (review 7, R7-1)", () => {
  test("a file with COMMIT: not recorded, and the message says its work may be committed and names what is open", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_commit.sql"), `${probe("zz_committed")}${grantTo("zz_committed")}commit;\n`);
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_commit.sql");
    expect(r.err).toMatch(/ended the migrator's transaction/);
    expect(r.err).toMatch(/NOT recorded as applied/);
    expect(r.err).toMatch(/may be committed/);
    expect(r.err).toContain("public.zz_committed()");
    // It must not claim the file left nothing behind.
    expect(r.err).not.toMatch(/9001_commit\.sql not applied/);
    expect(await applied(db)).not.toContain("9001_commit.sql");
    // The truth the message has to match: the function is there and open.
    expect(await functionExists(db, "zz_committed")).toBe(true);
    expect(await openToEveryone(db)).toEqual(["zz_committed()"]);
    // And no later run goes ahead as if nothing had happened.
    const again = await migrate(urlFor(db, ownerRole), dir);
    expect(again.code).toBe(1);
    expect(again.err).toContain("public.zz_committed()");
    expect(again.err).toMatch(/executable by PUBLIC/);
  });

  test("a file that commits and opens a transaction of its own is refused too, and its second half is rolled back", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_swap.sql"), "create table public.zz_first (n int);\ncommit;\nbegin;\ncreate table public.zz_second (n int);\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/ended the migrator's transaction/);
    expect(r.err).not.toMatch(/Now executable by PUBLIC/);
    expect(await applied(db)).not.toContain("9001_swap.sql");
    expect(await tableExists(db, "zz_first")).toBe(true);
    expect(await tableExists(db, "zz_second")).toBe(false);
  });

  test("a file with ROLLBACK is refused the same way and the files after it are not run", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_rollback.sql"), "create table public.zz_first (n int);\nrollback;\n");
    writeFileSync(join(dir, "9002_table.sql"), "create table public.zz_plain (n int);\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_rollback.sql");
    expect(r.err).toMatch(/ended the migrator's transaction/);
    expect(await applied(db)).toHaveLength(fileCount);
    expect(await tableExists(db, "zz_first")).toBe(false);
    expect(await tableExists(db, "zz_plain")).toBe(false);
  });
});

describe("nothing a file leaves to run later gets past the check unreported (review 7, R7-2)", () => {
  const lateGrant = (fn: string, target: string): string =>
    `create function public.${fn}() returns trigger language plpgsql set search_path = pg_catalog, public, pg_temp as $$ begin grant execute on function public.${target}() to public; return null; end $$;\n`;

  test("a deferred constraint trigger that grants at commit is made to run before the check, and the file is rolled back", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_deferred.sql"),
      `create table public.zz_t (n int);\n${probe("zz_deferred")}${lateGrant("zz_late", "zz_deferred")}`
      + "create constraint trigger zz_c after insert on public.zz_t deferrable initially deferred for each row execute function public.zz_late();\n"
      + "insert into public.zz_t values (1);\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_deferred.sql not applied");
    expect(r.err).toMatch(/executable by PUBLIC/);
    expect(r.err).toContain("public.zz_deferred()");
    expect(await applied(db)).not.toContain("9001_deferred.sql");
    expect(await functionExists(db, "zz_deferred")).toBe(false);
    expect(await tableExists(db, "zz_t")).toBe(false);
    expect(await openToEveryone(db)).toEqual([]);
  });

  test("a trigger on the migrator's own record cannot grant after the check", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_on_record.sql"),
      `${probe("zz_recorded")}${lateGrant("zz_late", "zz_recorded")}`
      + "create trigger zz_r after insert on public.schema_migrations for each row execute function public.zz_late();\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_on_record.sql not applied");
    expect(r.err).toContain("public.zz_recorded()");
    expect(await applied(db)).not.toContain("9001_on_record.sql");
    expect(await functionExists(db, "zz_recorded")).toBe(false);
    expect(await openToEveryone(db)).toEqual([]);
  });

  test("work that still reaches the commit is reported as applied and open, with a failing exit, and stops the next run", async () => {
    const { db, dir } = await scratch();
    // The first deferred trigger runs when the migrator makes constraints
    // immediate. It defers them again and queues a second one, which then runs
    // at the commit itself, after the check. Nothing can roll that back.
    writeFileSync(join(dir, "9001_twice.sql"),
      `create table public.zz_a (n int);\ncreate table public.zz_b (n int);\n${probe("zz_at_commit")}${lateGrant("zz_late", "zz_at_commit")}`
      + "create function public.zz_again() returns trigger language plpgsql set search_path = pg_catalog, public, pg_temp as $$ begin set constraints all deferred; insert into public.zz_b values (1); return null; end $$;\n"
      + "create constraint trigger zz_ca after insert on public.zz_a deferrable initially deferred for each row execute function public.zz_again();\n"
      + "create constraint trigger zz_cb after insert on public.zz_b deferrable initially deferred for each row execute function public.zz_late();\n"
      + "insert into public.zz_a values (1);\n");
    writeFileSync(join(dir, "9002_table.sql"), "create table public.zz_plain (n int);\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("9001_twice.sql IS applied and recorded");
    expect(r.err).toMatch(/executable by PUBLIC/);
    expect(r.err).toContain("public.zz_at_commit()");
    expect(r.err).not.toMatch(/not applied/);
    // The truth the message has to match.
    expect(await applied(db)).toContain("9001_twice.sql");
    expect(await openToEveryone(db)).toEqual(["zz_at_commit()"]);
    // The file after it was not run, and no later run goes ahead.
    expect(await tableExists(db, "zz_plain")).toBe(false);
    const again = await migrate(urlFor(db, ownerRole), dir);
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/nothing applied/);
    expect(again.err).toContain("public.zz_at_commit()");
    expect(await tableExists(db, "zz_plain")).toBe(false);
  });

  test("at every start, also with nothing to apply and for any role, an open function is a failing exit", async () => {
    const { db, dir } = await scratch();
    // Created outside the migrator by a role with no default: open to PUBLIC.
    await query(urlFor(db), probe("zz_outside"));
    expect(await openToEveryone(db)).toEqual(["zz_outside()"]);
    for (const url of [urlFor(db, ownerRole), urlFor(db, otherRole)]) {
      const r = await migrate(url, dir);
      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toMatch(/nothing applied/);
      expect(r.err).toMatch(/executable by PUBLIC/);
      expect(r.err).toContain("public.zz_outside()");
    }
    await query(urlFor(db), "revoke execute on function public.zz_outside() from public");
    const clean = await migrate(urlFor(db, otherRole), dir);
    expect([clean.code, clean.out.trim(), clean.err]).toEqual([0, `migrate: 0 applied, ${fileCount} already in place`, ""]);
  });
});

describe("the checks do not depend on the search_path a file leaves (review 7, R7-3)", () => {
  // An = operator for (oid, integer) that is never true, in a schema placed
  // first. An unqualified "grantee = 0" picks it over the built-in one.
  const hostile =
    "create schema zz_evil;\n"
    + "create function zz_evil.never(oid, integer) returns boolean language sql immutable set search_path = pg_catalog, pg_temp as 'select false';\n"
    + "create operator zz_evil.= (leftarg = oid, rightarg = integer, function = zz_evil.never);\n"
    + "set search_path = zz_evil, pg_catalog, public;\n";

  test("a hostile = operator first on the search_path does not blind the outcome check", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_blind.sql"), `${hostile}${probe("zz_blind")}${grantTo("zz_blind")}`);
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_blind.sql not applied");
    expect(r.err).toMatch(/executable by PUBLIC/);
    expect(r.err).toContain("public.zz_blind()");
    expect(await applied(db)).not.toContain("9001_blind.sql");
    expect(await functionExists(db, "zz_blind")).toBe(false);
    expect(await openToEveryone(db)).toEqual([]);
  });

  test("with that operator left on the session's search_path, the checks before and after later files still see straight", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_path.sql"), hostile);
    writeFileSync(join(dir, "9002_table.sql"), "create table public.zz_plain (n int);\n");
    writeFileSync(join(dir, "9003_open.sql"), `${probe("zz_blind")}${grantTo("zz_blind")}`);
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9003_open.sql not applied");
    expect(r.err).toContain("public.zz_blind()");
    const names = await applied(db);
    // The clean file is applied: the default is still seen to be held.
    expect(names).toContain("9001_path.sql");
    expect(names).toContain("9002_table.sql");
    expect(names).not.toContain("9003_open.sql");
    expect(await tableExists(db, "zz_plain")).toBe(true);
    expect(await functionExists(db, "zz_blind")).toBe(false);
  });

  test("a role whose search_path puts that operator first is still stopped at the start by an open function", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_path.sql"), hostile);
    expect((await migrate(urlFor(db, ownerRole), dir)).code).toBe(0);
    await query(urlFor(db), `alter role ${ownerRole} in database ${db} set search_path = zz_evil, pg_catalog, public`);
    await query(urlFor(db), probe("zz_outside"));
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/nothing applied/);
    expect(r.err).toContain("public.zz_outside()");
  });
});

describe("what counts as a function of the system, and what is someone else's (review 7, R7-4, R7-5)", () => {
  test("a function a superuser creates in pg_catalog is not taken for one of PostgreSQL's own", async () => {
    // The only test that migrates as a superuser: creating in pg_catalog needs one.
    const { db, dir } = await empty("postgres");
    const first = await migrate(urlFor(db));
    expect([first.code, first.out.trim(), first.err]).toEqual([0, `migrate: ${fileCount} applied, 0 already in place`, ""]);
    writeFileSync(join(dir, "9001_system.sql"),
      "create function pg_catalog.zz_sys() returns int language sql set search_path = pg_catalog, pg_temp as 'select 1';\ngrant execute on function pg_catalog.zz_sys() to public;\n");
    const r = await migrate(urlFor(db), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_system.sql not applied");
    expect(r.err).toMatch(/executable by PUBLIC/);
    expect(r.err).toContain("zz_sys()");
    expect(await applied(db)).not.toContain("9001_system.sql");
    expect(await functionExists(db, "zz_sys")).toBe(false);
  });

  test("another session's temporary function does not stop a migration, and no other role can reach it", async () => {
    const { db, dir } = await scratch();
    const other = new pg.Client({ connectionString: urlFor(db) });
    await other.connect();
    try {
      await other.query("create function pg_temp.zz_tmp() returns int language sql as 'select 1'");
      const temp = (await other.query("select n.nspname as s, has_function_privilege('public', p.oid, 'execute') as open from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'zz_tmp'")).rows[0];
      expect(temp.open).toBe(true);
      expect(await callableByOther(db, "1")).toBe(true);
      expect(await callableByOther(db, `${temp.s}.zz_tmp()`)).toBe(false);
      writeFileSync(join(dir, "9001_table.sql"), "create table public.zz_plain (n int);\n");
      const r = await migrate(urlFor(db, ownerRole), dir);
      expect([r.code, r.out.trim(), r.err]).toEqual([0, `migrate: 1 applied, ${fileCount} already in place`, ""]);
    } finally {
      await other.end();
    }
  });

  test("a temporary function the file itself creates and opens is counted", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_temp.sql"),
      "create function pg_temp.zz_mine() returns int language sql as 'select 1';\ngrant execute on function pg_temp.zz_mine() to public;\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_temp.sql not applied");
    expect(r.err).toContain("zz_mine()");
    expect(await applied(db)).not.toContain("9001_temp.sql");
  });
});

describe("routines that are not plain functions, and the default between two files (review 7, R7-6)", () => {
  test("a procedure opened to PUBLIC is rolled back", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_procedure.sql"),
      "create procedure public.zz_proc() language sql set search_path = pg_catalog, pg_temp as 'select 1';\ngrant execute on procedure public.zz_proc() to public;\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_procedure.sql not applied");
    expect(r.err).toContain("public.zz_proc()");
    expect(await functionExists(db, "zz_proc")).toBe(false);
  });

  test("an aggregate opened to PUBLIC is rolled back", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_aggregate.sql"),
      "create aggregate public.zz_agg(integer) (sfunc = pg_catalog.int4pl, stype = integer);\ngrant execute on function public.zz_agg(integer) to public;\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_aggregate.sql not applied");
    expect(r.err).toContain("public.zz_agg(integer)");
    expect(await functionExists(db, "zz_agg")).toBe(false);
  });

  test("the default is required before every file: lost by the first of two, the second is refused", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_lose_default.sql"), `alter default privileges for role ${ownerRole} grant execute on functions to public;\n`);
    writeFileSync(join(dir, "9002_table.sql"), "create table public.zz_plain (n int);\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9002_table.sql not applied");
    expect(r.err).toMatch(/no default privilege/);
    const names = await applied(db);
    expect(names).toContain("9001_lose_default.sql");
    expect(names).not.toContain("9002_table.sql");
    expect(await tableExists(db, "zz_plain")).toBe(false);
  });
});

const recordRules = async (db: string): Promise<number> =>
  (await query(urlFor(db), "select (select count(*) from pg_rules where tablename = 'schema_migrations')::int + (select count(*) from pg_trigger where tgrelid = 'public.schema_migrations'::regclass and not tgisinternal)::int as n")).rows[0].n;

describe("a file is only called applied when its record is stored (review 8, R8-1)", () => {
  test("a rule that swallows the migrator's record: not applied, rolled back, and the rule is gone with it", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_rule.sql"),
      "create table public.zz_plain (n int);\ncreate rule zz_nothing as on insert to public.schema_migrations do instead nothing;\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("9001_rule.sql not applied");
    expect(r.err).toMatch(/record .* not stored/);
    // The truth the message has to match.
    expect(await applied(db)).toHaveLength(fileCount);
    expect(await tableExists(db, "zz_plain")).toBe(false);
    expect(await recordRules(db)).toBe(0);
  });

  test("a BEFORE INSERT trigger that drops the record is refused the same way, and the files after it are not run", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_trigger.sql"),
      "create table public.zz_plain (n int);\n"
      + "create function public.zz_drop_row() returns trigger language plpgsql set search_path = pg_catalog, public, pg_temp as $$ begin return null; end $$;\n"
      + "create trigger zz_d before insert on public.schema_migrations for each row execute function public.zz_drop_row();\n");
    writeFileSync(join(dir, "9002_table.sql"), "create table public.zz_second (n int);\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("9001_trigger.sql not applied");
    expect(r.err).toMatch(/record .* not stored/);
    expect(await applied(db)).toHaveLength(fileCount);
    expect(await tableExists(db, "zz_plain")).toBe(false);
    expect(await tableExists(db, "zz_second")).toBe(false);
    expect(await functionExists(db, "zz_drop_row")).toBe(false);
    expect(await recordRules(db)).toBe(0);
  });

  test("a trigger that stores the record under another checksum is refused: the record must be the migrator's own", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_other.sql"),
      "create function public.zz_rewrite() returns trigger language plpgsql set search_path = pg_catalog, public, pg_temp as $$ begin new.checksum := 'not the checksum'; return new; end $$;\n"
      + "create trigger zz_w before insert on public.schema_migrations for each row execute function public.zz_rewrite();\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("9001_other.sql not applied");
    expect(r.err).toMatch(/record .* not stored/);
    expect(await applied(db)).toHaveLength(fileCount);
    expect(await recordRules(db)).toBe(0);
  });

  test("a deferred trigger that removes the record is made to run before the record is read back, and the file is rolled back", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_deferred_unrecord.sql"),
      "create table public.zz_plain (n int);\n"
      + "create function public.zz_unrecord() returns trigger language plpgsql set search_path = pg_catalog, public, pg_temp as $$ begin delete from public.schema_migrations where name = new.name; return null; end $$;\n"
      + "create constraint trigger zz_u after insert on public.schema_migrations deferrable initially deferred for each row execute function public.zz_unrecord();\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("9001_deferred_unrecord.sql not applied");
    expect(r.err).toMatch(/record .* not stored/);
    expect(r.err).not.toMatch(/IS applied/);
    expect(await applied(db)).toHaveLength(fileCount);
    expect(await tableExists(db, "zz_plain")).toBe(false);
    expect(await recordRules(db)).toBe(0);
  });

  test("a record removed at the commit itself is reported as applied and not recorded, with a failing exit", async () => {
    const { db, dir } = await scratch();
    // As in the R7-2 test: the first deferred trigger runs when the migrator
    // makes constraints immediate, defers again and queues a second one, which
    // deletes the record at the commit, after the migrator has read it back.
    writeFileSync(join(dir, "9001_unrecord.sql"),
      "create table public.zz_a (n int);\ncreate table public.zz_b (n int);\n"
      + "create function public.zz_again() returns trigger language plpgsql set search_path = pg_catalog, public, pg_temp as $$ begin set constraints all deferred; insert into public.zz_b values (1); return null; end $$;\n"
      + "create function public.zz_unrecord() returns trigger language plpgsql set search_path = pg_catalog, public, pg_temp as $$ begin delete from public.schema_migrations where name = '9001_unrecord.sql'; return null; end $$;\n"
      + "create constraint trigger zz_ca after insert on public.zz_a deferrable initially deferred for each row execute function public.zz_again();\n"
      + "create constraint trigger zz_cb after insert on public.zz_b deferrable initially deferred for each row execute function public.zz_unrecord();\n"
      + "insert into public.zz_a values (1);\n");
    writeFileSync(join(dir, "9002_table.sql"), "create table public.zz_second (n int);\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("9001_unrecord.sql IS applied");
    expect(r.err).toMatch(/record is NOT in public\.schema_migrations/);
    expect(r.err).not.toMatch(/IS applied and recorded/);
    expect(r.err).not.toMatch(/not applied/);
    // The truth the message has to match: committed, and no record.
    expect(await tableExists(db, "zz_a")).toBe(true);
    expect(await applied(db)).toHaveLength(fileCount);
    expect(await tableExists(db, "zz_second")).toBe(false);
  });
});

describe("a file that ends the transaction and then fails is still reported as having ended it (review 8, R8-2)", () => {
  test("commit, then an error: the message carries the error, the commit, the record and what is open", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_commit_fail.sql"), `${probe("zz_committed")}${grantTo("zz_committed")}commit;\nselect 1/0;\n`);
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("9001_commit_fail.sql");
    expect(r.err).toMatch(/division by zero/);
    expect(r.err).toMatch(/ended the migrator's transaction with a COMMIT/);
    expect(r.err).toMatch(/NOT recorded as applied/);
    expect(r.err).toContain("Now executable by PUBLIC: public.zz_committed()");
    // The truth the message has to match.
    expect(await applied(db)).not.toContain("9001_commit_fail.sql");
    expect(await functionExists(db, "zz_committed")).toBe(true);
    expect(await openToEveryone(db)).toEqual(["zz_committed()"]);
  });

  test("rollback, a transaction of its own that commits, then an error: reported as ended, not as a plain failure", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_own.sql"),
      "create table public.zz_first (n int);\nrollback;\nbegin;\ncreate table public.zz_second (n int);\ncommit;\nselect 1/0;\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_own.sql");
    expect(r.err).toMatch(/division by zero/);
    expect(r.err).toMatch(/migrator's transaction was no longer open/);
    expect(r.err).toMatch(/may be committed/);
    expect(r.err).toMatch(/NOT recorded as applied/);
    expect(r.err).not.toMatch(/with a COMMIT/);
    expect(await tableExists(db, "zz_first")).toBe(false);
    expect(await tableExists(db, "zz_second")).toBe(true);
    expect(await applied(db)).toHaveLength(fileCount);
  });

  test("commit, a transaction of its own, then an error inside it: the migrator's commit is still reported", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_inside.sql"),
      "create table public.zz_first (n int);\ncommit;\nbegin;\ncreate table public.zz_second (n int);\nselect 1/0;\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/division by zero/);
    expect(r.err).toMatch(/ended the migrator's transaction with a COMMIT/);
    expect(await tableExists(db, "zz_first")).toBe(true);
    expect(await tableExists(db, "zz_second")).toBe(false);
  });

  test("an ordinary failure inside the migrator's transaction is reported as only that, and everything is rolled back", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_fail.sql"), `create table public.zz_plain (n int);\n${probe("zz_gone")}${grantTo("zz_gone")}select 1/0;\n`);
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe("migrate: division by zero");
    expect(await applied(db)).toHaveLength(fileCount);
    expect(await tableExists(db, "zz_plain")).toBe(false);
    expect(await functionExists(db, "zz_gone")).toBe(false);
    // Nothing is left that stops the next run.
    rmSync(join(dir, "9001_fail.sql"));
    const again = await migrate(urlFor(db, ownerRole), dir);
    expect([again.code, again.out.trim(), again.err]).toEqual([0, `migrate: 0 applied, ${fileCount} already in place`, ""]);
  });
});

describe("\"not recorded\" is read from the table, not assumed (review 8, R8-3)", () => {
  test("a file that writes its own record and commits: the message says the record is there", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_self.sql"),
      "create table public.zz_first (n int);\ninsert into public.schema_migrations (name, checksum) values ('9001_self.sql', 'written by the file');\ncommit;\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/ended the migrator's transaction/);
    expect(r.err).not.toMatch(/NOT recorded/);
    expect(r.err).toMatch(/record for it IS in public\.schema_migrations/);
    expect(r.err).toMatch(/not written by the migrator \(with another checksum, so the next run will refuse the file as changed\)/);
    // The truth the message has to match.
    expect(await applied(db)).toContain("9001_self.sql");
    expect(await tableExists(db, "zz_first")).toBe(true);
    // The file's own checksum is not the file's content, so the next run refuses.
    const again = await migrate(urlFor(db, ownerRole), dir);
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/9001_self\.sql changed after it was applied/);
  });

  test("the same file failing after its commit: the record it wrote is still reported", async () => {
    const { db, dir } = await scratch();
    writeFileSync(join(dir, "9001_self.sql"),
      "insert into public.schema_migrations (name, checksum) values ('9001_self.sql', 'written by the file');\ncommit;\nselect 1/0;\n");
    const r = await migrate(urlFor(db, ownerRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/with a COMMIT/);
    expect(r.err).not.toMatch(/NOT recorded/);
    expect(r.err).toMatch(/record for it IS in public\.schema_migrations/);
    expect(await applied(db)).toContain("9001_self.sql");
  });
});

describe("the checks before a file do not depend on the role's search_path either (run 10 paired mutants)", () => {
  // Run 10: with the operators unqualified AND one pre-file check run without
  // the forced search_path, no test failed. These two put a hostile operator
  // first on the migrating role's own search_path, where it is in force before
  // any file runs.
  const evil = async (db: string, fn: string, types: string, role: string): Promise<void> => {
    await query(urlFor(db), "create schema zz_evil");
    await query(urlFor(db), `create function zz_evil.eq(${types}) returns boolean language sql immutable set search_path = pg_catalog, pg_temp as '${fn}'`);
    await query(urlFor(db), `revoke execute on function zz_evil.eq(${types}) from public`);
    await query(urlFor(db), `grant execute on function zz_evil.eq(${types}) to ${role}`);
    await query(urlFor(db), `create operator zz_evil.= (leftarg = ${types.split(", ")[0]}, rightarg = ${types.split(", ")[1]}, function = zz_evil.eq)`);
    await query(urlFor(db), `grant usage on schema zz_evil to ${role}`);
    await query(urlFor(db), `alter role ${role} in database ${db} set search_path = zz_evil, pg_catalog, public`);
  };

  test("a name = name operator that is always true does not make another role the owner", async () => {
    const { db, dir } = await scratch();
    await evil(db, "select true", "name, name", otherRole);
    // The operator is really in force for this login.
    expect((await query(urlFor(db, otherRole), "select 'a'::name = 'b'::name as fooled")).rows[0].fooled).toBe(true);
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_not_owner"));
    const r = await migrate(urlFor(db, otherRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/does not own public\.sale/);
    expect(r.err).toContain(`owner is ${ownerRole}`);
    expect(await applied(db)).not.toContain("9001_probe.sql");
    expect(await functionExists(db, "zz_not_owner")).toBe(false);
  });

  test("an oid = oid operator that matches any role does not lend the new owner someone else's default", async () => {
    const { db, dir } = await scratch();
    await query(urlFor(db), `reassign owned by ${ownerRole} to ${otherRole}`);
    // True whenever the right side is not 0, so "the default of this role"
    // matches the old owner's entry, while "granted to PUBLIC" (= 0) reads as usual.
    await evil(db, "select $2 operator(pg_catalog.<>) 0::pg_catalog.oid or $1 operator(pg_catalog.=) $2", "oid, oid", otherRole);
    expect((await query(urlFor(db, otherRole), "select 1::oid = 2::oid as fooled, 1::oid = 0::oid as zero")).rows[0]).toEqual({ fooled: true, zero: false });
    expect((await query(urlFor(db), "select defaclrole::regrole::text as role from pg_default_acl")).rows).toEqual([{ role: ownerRole }]);
    writeFileSync(join(dir, "9001_probe.sql"), probe("zz_borrowed"));
    const r = await migrate(urlFor(db, otherRole), dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("9001_probe.sql not applied");
    expect(r.err).toMatch(/no default privilege/);
    expect(await applied(db)).not.toContain("9001_probe.sql");
    expect(await functionExists(db, "zz_borrowed")).toBe(false);
  });
});
