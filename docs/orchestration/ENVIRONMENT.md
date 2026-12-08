# Running a cycle in the cloud workspace

Each hourly run starts in a fresh workspace. Nothing from the last run is on disk except what is in this repository.

## Database

PostgreSQL 16 binaries are normally at `/usr/lib/postgresql/16/bin`. If they are missing, install PostgreSQL 16 from the system package manager, or record the blocker in the ledger and work on slices that need no database. The server stops between turns, so start it at the top of each run:

```
mkdir -p /tmp/pg && chown postgres /tmp/pg
su postgres -c "/usr/lib/postgresql/16/bin/initdb -D /tmp/pg/data -U postgres --auth=trust"      # first time only
su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pg/data -o '-p 55432 -c listen_addresses=127.0.0.1 -k /tmp/pg' -l /tmp/pg/log -w start"
su postgres -c "psql -h 127.0.0.1 -p 55432 -U postgres -c \"alter user postgres password 'ci'\" -c 'create database gonzos_test'"
```

Then, with throwaway values that exist only in the workspace:

```
export MIGRATION_DATABASE_URL='postgres://postgres:ci@127.0.0.1:55432/gonzos_test?sslmode=disable'
export APP_DB_USER=gonzos_app APP_DB_PASSWORD="$(head -c 18 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9')"
export DATABASE_URL="postgres://$APP_DB_USER:$APP_DB_PASSWORD@127.0.0.1:55432/gonzos_test?sslmode=disable"
npm ci && npm run typecheck && npm run migrate && node scripts/provision-app-login.mjs && npm test
```

Sales cannot be deleted, so the scratch database grows with every test run. It is disposable: it lives only in the workspace.

Two protections are settings of the database itself, not rows in it: the revoke of temporary objects (migration 0005) and the default privilege that keeps new functions from PUBLIC (migration 0006). A database made by any route other than running the migrations must be checked for both: `create database ... template` keeps the second and loses the first. Run migrations as the role that owns the tables. For mutation runs, give each mutant its own freshly migrated database: copy db/migrations, change one thing in the copy, and run the migrator with `MIGRATIONS_DIR` pointing at the copy (the variable exists for tests and mutation runs only).

The migrator refuses to apply a file unless the current role owns public.sale and, once migration 0006 is applied, holds the default privilege that keeps new functions from PUBLIC; and it rolls a file back if any function outside the system schemas is executable by PUBLIC after it. Consequences: after an ownership transfer the new owner needs its own default (`alter default privileges for role <new owner> revoke execute on functions from public`) before it can migrate; an extension installed in the database stops every migration until its functions are revoked from PUBLIC (R7-5). Since run 10 the migrator also refuses to start, even with nothing to apply, while any routine that is not PostgreSQL's own is executable by PUBLIC; it reports a file that ends the transaction; and it checks again after each commit. Migration files must not contain COMMIT or ROLLBACK, and must not touch public.schema_migrations at all: since run 11 a rule or trigger on it is refused, and since run 12 so is anything that makes it other than a plain table: row level security, a view or another table in its place, another owner, a lost primary key, unlogged. Since run 13 any table that inherits from it, or that it inherits from, is refused too, and its rows are read with ONLY. Since run 14 it must also be a table of no type with exactly the columns name, checksum, applied_at as the migrator makes them (pg_catalog text, text, timestamptz, not null, default collation, in that order), and neither the table nor a column may depend on anything but the schema public: a database whose record table was made by hand in another shape, or made a member of an extension, stops every run until it is put right. Defaults, generated columns and check constraints are not checked yet (R12-1, R12-2). A dump and restore keeps the table as the migrator expects it (review 12 ran one). Tests that lock pg_catalog.pg_proc exclusively must not open a new connection or call a new function while the lock is queued or held (run 13: the test hung until its poll ran on a session that had asked the same question before). Since run 12 the migrator also refuses to start while public.schema_migrations is not that plain table, and refuses a file unless the migrating role owns it: after an ownership transfer, transfer public.schema_migrations too. After a mutation pass, count the `zz_` databases and roles in the cluster; run mutant batches in the background (a foreground command is killed at 10 minutes and a killed run leaves its databases; run 12 left 142 that way); since run 11 four copies of the migrator tests at once leave none (the cleanup hook has its own 180 s timeout; the 10 s default was the cause of R8-6).

The migrator needs CREATE on schema public even for a run with nothing to apply.

Mutants of a migration (run 15): a script copies db/migrations, changes one string in the copy, makes a database `zz_<slice>_<mutant>`, migrates it with `MIGRATIONS_DIR`, provisions the application login (the same login serves every database; set `DATABASE_URL` to the mutant's database), and runs `npx vitest run --exclude tests/migrator.db.test.ts`. About 12 s a mutant one at a time; 36 mutants and the control took about 8 minutes in the background while the reviewer worked in the same cluster under its own prefix. A test in tests/migrator.db.test.ts that sets a migration aside must set aside every later file with it: the migrator refuses a file that sorts before one already applied.

## Lightspeed

Access is read-only and comes from the cloud environment, in one of two ways. Check both at the start of a run:

1. A network secret on the environment. The token never enters the workspace: the environment adds it to requests for `gonzosbar.retail.lightspeed.app`. Test with a plain request and no Authorization header: `curl -s -o /dev/null -w '%{http_code}' 'https://gonzosbar.retail.lightspeed.app/api/2.0/outlets'`. A 200 means access is in place.
2. `LS_PERSONAL_TOKEN` as an environment variable. Send it as `Authorization: Bearer`. Never print or commit it.

GET requests only. A curl code 000 with a proxy note of HTTP 403 for the host means the workspace egress proxy does not allow the host: nothing inside the run can change that. If neither works, do not ask for a token and do not look for one anywhere else: work from `docs/reference/` and Lightspeed's published documentation, and mark parity rows as built, not verified. Record in the ledger which kind of access the run had.

A browser signed in to Lightspeed is usually not available to an unattended run. Never enter a password or submit a sign-in form.

## Git

- Work on a branch named for the slice. After independent review, merge it into `develop` and push `develop`. Never push to `main`.
- GitHub pull requests may not be available from the workspace. A pushed branch plus the ledger entry is the record.
- Branch deletion may be refused. Leave merged branches in place.
