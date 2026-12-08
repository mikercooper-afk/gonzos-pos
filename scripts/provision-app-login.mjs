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

const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
} catch (e) {
  console.error(`provision: cannot connect to the database (${e.code ?? "error"})`);
  process.exit(1);
}
try {
  const exists = (await client.query("select 1 from pg_roles where rolname = $1", [user])).rowCount > 0;
  const template = exists
    ? "alter role %I login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password %L"
    : "create role %I login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password %L in role app_role";
  const ddl = (await client.query("select format($1, $2::text, $3::text) as ddl", [template, user, password])).rows[0].ddl;
  await client.query(ddl);
  if (exists) await client.query((await client.query("select format('grant app_role to %I', $1::text) as ddl", [user])).rows[0].ddl);
  console.log(`provision: login ${exists ? "updated" : "created"}`);
} catch (e) {
  console.error(`provision: ${String(e.message).replace(password, "***")}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
