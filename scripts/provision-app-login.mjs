// main: creates or updates the login the application connects with. It is a
// member of app_role, is not a superuser and owns nothing, so the grants and
// triggers are a real boundary. Run as the owner. Name and password come from
// the environment and are never printed or committed.
import pg from "pg";

const url = process.env.MIGRATION_DATABASE_URL;
const user = process.env.APP_DB_USER;
const password = process.env.APP_DB_PASSWORD;
if (!url || !user || !password) {
  console.error("provision: MIGRATION_DATABASE_URL, APP_DB_USER and APP_DB_PASSWORD are required");
  process.exit(2);
}
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(user)) {
  console.error("provision: APP_DB_USER must be a plain lower-case identifier");
  process.exit(2);
}
if (user === "postgres" || user === "app_role" || user.startsWith("pg_")) {
  console.error("provision: APP_DB_USER is a reserved name");
  process.exit(2);
}

const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
} catch (e) {
  console.error(`provision: cannot connect to the database (${e.code ?? "error"})`);
  process.exit(1);
}
try {
  const me = (await client.query("select current_user as name")).rows[0].name;
  if (user === me) throw new Error("APP_DB_USER is the owner login; the application must use a different one");
  const owns = (await client.query("select count(*)::int as n from pg_class c join pg_roles r on r.oid = c.relowner where r.rolname = $1", [user])).rows[0].n;
  if (owns > 0) throw new Error("that role owns database objects and cannot be the application login");
  await client.query("BEGIN");
  // Keep the password out of the server log if a statement fails.
  await client.query("set local log_min_error_statement = panic");
  await client.query("set local log_statement = none");
  const exists = (await client.query("select 1 from pg_roles where rolname = $1", [user])).rowCount > 0;
  const template = exists
    ? "alter role %I login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password %L"
    : "create role %I login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password %L in role app_role";
  const ddl = (await client.query("select format($1, $2::text, $3::text) as ddl", [template, user, password])).rows[0].ddl;
  await client.query(ddl);
  if (exists) await client.query((await client.query("select format('grant app_role to %I', $1::text) as ddl", [user])).rows[0].ddl);
  await client.query("COMMIT");
  console.log(`provision: login ${exists ? "updated" : "created"}`);
} catch (e) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(`provision: ${String(e.message).replaceAll(password, "***")}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
