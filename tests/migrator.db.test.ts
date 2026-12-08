// Review 5 (8 December 2026), finding F2: the default that keeps new functions
// from PUBLIC belongs to the role that owns the tables. A migration run by any
// other role would create functions everyone can execute, so the migrator
// refuses to apply a file unless it is connected as the owner of public.sale.
//
// Runs scripts/migrate.mjs as a child process against its own scratch database.
// Needs MIGRATION_DATABASE_URL to be a role that may create databases and roles.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const adminUrl = process.env.MIGRATION_DATABASE_URL ?? "";
const tag = randomBytes(6).toString("hex");
const dbName = `zz_migrator_${tag}`;
const otherRole = `zz_other_${tag}`;
const otherPassword = randomBytes(12).toString("hex");
const repoMigrations = join(import.meta.dirname, "..", "db", "migrations");
const script = join(import.meta.dirname, "..", "scripts", "migrate.mjs");
const fileCount = readdirSync(repoMigrations).filter((f) => f.endsWith(".sql")).length;

const urlFor = (user?: string, password?: string): string => {
  const u = new URL(adminUrl);
  u.pathname = `/${dbName}`;
  if (user) { u.username = user; u.password = password ?? ""; }
  return u.toString();
};
type Run = { code: number; out: string; err: string };
const migrate = (url: string, dir?: string): Promise<Run> => new Promise((resolve) => {
  const env: NodeJS.ProcessEnv = { ...process.env, MIGRATION_DATABASE_URL: url };
  delete env.MIGRATIONS_DIR;
  if (dir) env.MIGRATIONS_DIR = dir;
  execFile(process.execPath, [script], { env }, (error, stdout, stderr) => {
    resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, out: stdout, err: stderr });
  });
});
const query = async (url: string, sql: string, params: unknown[] = []): Promise<pg.QueryResult> => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await c.query(sql, params); } finally { await c.end(); }
};
const applied = async (): Promise<string[]> =>
  (await query(urlFor(), "select name from schema_migrations order by 1")).rows.map((r) => r.name as string);
const functionExists = async (name: string): Promise<boolean> =>
  (await query(urlFor(), "select count(*)::int as n from pg_proc where proname = $1", [name])).rows[0].n === 1;

let dir = "";
beforeAll(async () => {
  await query(adminUrl, `create database ${dbName}`);
  await query(adminUrl, `create role ${otherRole} login superuser password '${otherPassword}'`);
  dir = mkdtempSync(join(tmpdir(), "gonzos-migrations-"));
  cpSync(repoMigrations, dir, { recursive: true });
});
afterAll(async () => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  await query(adminUrl, `drop database if exists ${dbName} with (force)`);
  await query(adminUrl, `drop role if exists ${otherRole}`);
});

describe("the migrator only applies files as the role that owns the sale tables", () => {
  test("an empty database is migrated in full by the role that will own the tables", async () => {
    const r = await migrate(urlFor());
    expect([r.code, r.out.trim()]).toEqual([0, `migrate: ${fileCount} applied, 0 already in place`]);
    expect((await applied()).length).toBe(fileCount);
  });

  test("a later file is refused for any other role, even a superuser, and nothing of it is stored", async () => {
    writeFileSync(join(dir, "9001_probe.sql"), "create function public.zz_late_one() returns int language sql set search_path = pg_catalog, public, pg_temp as 'select 1';\n");
    const r = await migrate(urlFor(otherRole, otherPassword), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/does not own public\.sale/);
    expect(r.err).toContain("9001_probe.sql");
    expect(r.err).not.toContain(otherPassword);
    expect(await applied()).not.toContain("9001_probe.sql");
    expect(await functionExists("zz_late_one")).toBe(false);
  });

  test("the check is made before every file, not only the first", async () => {
    // The first new file hands the sale table to the other role, so the role
    // that ran it no longer owns the tables when the second file is reached.
    writeFileSync(join(dir, "9002_give_away.sql"), `alter table public.sale owner to ${otherRole};\n`);
    writeFileSync(join(dir, "9003_probe.sql"), "create function public.zz_late_two() returns int language sql set search_path = pg_catalog, public, pg_temp as 'select 1';\n");
    const r = await migrate(urlFor(), dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/does not own public\.sale/);
    expect(r.err).toContain("9003_probe.sql");
    const names = await applied();
    expect(names).toContain("9001_probe.sql");
    expect(names).toContain("9002_give_away.sql");
    expect(names).not.toContain("9003_probe.sql");
    expect(await functionExists("zz_late_two")).toBe(false);
    // What the owner did create before giving the table away is withheld from PUBLIC.
    const everyone = (await query(urlFor(), "select has_function_privilege('public', 'public.zz_late_one()', 'execute') as x")).rows[0].x;
    expect(everyone).toBe(false);
  });

  test("with nothing left to apply, a role that owns nothing can still run the migrator as a no-op", async () => {
    rmSync(join(dir, "9003_probe.sql"));
    await query(urlFor(), `alter table public.sale owner to current_user`);
    const r = await migrate(urlFor(otherRole, otherPassword), dir);
    expect([r.code, r.out.trim()]).toEqual([0, `migrate: 0 applied, ${fileCount + 2} already in place`]);
    expect(await functionExists("zz_late_two")).toBe(false);
  });
});
