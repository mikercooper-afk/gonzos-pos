# Orchestration ledger

One entry per run. Real identities and measured results only.

## 2026-12-08, run 1 (interactive session, before the hourly task existed)

- Worker: Claude Code cloud session `session_01PiasTprXDb2FK6H2spyXge`. One builder. No independent reviewer was launched: review PENDING.
- Slice: F1 scaffold and part of F2 (venue, staff_user, append-only audit_event), integer-cents money type.
- Reference: live Lightspeed survey through the signed-in browser, saved in docs/reference/2026-12-08-live-survey.md.
- Environment: Node 22.23.5, npm 10.9.9, PostgreSQL 16.15 on 127.0.0.1, database gonzos_test.
- Results: see the baseline in docs/quality/baseline.json.
- Not done: Next.js app, staff login, CI not yet run on GitHub (no repository yet), mutation tests, independent review.
- Next run should do first: independent review of this slice, then F0 (complete the parity matrix from the back office screens), then F3.

## 2026-12-08, run 2 (same interactive session)

- Worker: same session. One builder. Independent review PENDING.
- Slice: sale arithmetic and settling (parity rows 8a and 9a), pure logic, no tables yet.
- Reference: 199 closed Lightspeed sales, 5 to 8 December 2026, docs/reference/2026-12-08-sale-arithmetic.md.
- Results: typecheck clean; 69 tests passed, 0 failed (4 files).
- Mutation pass on src/modules/sale/calc.ts: 20 mutants, 18 killed first time. Survivor 1 (line price truncated instead of rounded) killed by a new test. Survivor 2 was an equivalent mutant on a redundant guard; the guard was removed. Final: 19 eligible, 19 killed.
- Next run should do first: independent review of runs 1 and 2, then catalogue tables (products, taxes, product types, payment types) and the sale tables.

## 2026-12-08, run 3 (same interactive session)

- Worker: same session. One builder.
- Slice: catalogue and sale tables (migration 0002) and the sale-closing coordinator (`src/modules/sale/record.ts`). Parity rows 3, 5, 8, 9, 10 at the storage and posting level.
- Results: typecheck clean; 2 migrations applied; 108 tests passed, 0 failed (5 files).
- Mutation pass on record.ts: 20 mutants, 18 killed first time. Two survivors (a return against another venue's sale; an inactive cash type used for change) each killed by a new test. Final: 20 of 20.
- Database rules proved by test: a closed sale, its lines and its payments cannot be updated, deleted or added to by the app role or the owner; a refused sale leaves no rows and does not advance the invoice sequence; a repeated request posts once.
- Not covered yet: a return is not checked against the quantities of the original sale; parked sales (SAVED) have no coordinator; store credit is a tender type only; no stock movement on sale; no screens.
- Independent review: review 1 below.

## 2026-12-08, review 1 (independent)

- Reviewer: a separate reviewer agent launched from the builder session, read-only, which wrote none of the code. Reviewed commit `b5ed234c47029dd2f0b0998358ccc0feecb856f7`.
- What it ran: typecheck, migrate, the 108-test suite (all passed); its own decimal reference against calc.ts; probe tests against the scratch database, including 4 simultaneous duplicate requests and 40 concurrent sales.
- Financial verification: 3,029 sales, 3,029 settlements and 66,003 ex-VAT conversions compared with its own reference. 0 mismatches.
- Verdict: APPROVE WITH FINDINGS. 1 high, 6 medium, 5 low, plus test-quality notes. Recorded in docs/quality/defects.json.
- Open caveat it raised: on fractional quantities Lightspeed's two tax fields can differ; which one drives the amount due is not settled. Stays under P2.

## 2026-12-08, run 4 (same interactive session): fixes from review 1

- Worker: same builder session.
- Fixed: returns tied to the original sale (finding 1); concurrent duplicates replay instead of throwing (2); a reused key with a different request is refused (3); staff must belong to the venue and be active (4); lines and payments cannot be moved between sales, and sale tables cannot be truncated (5); composite foreign keys make venue_id agree (6); the application now connects as a separate non-superuser login that owns nothing (7); narrower grants, sales must start SAVED, the invoice sequence only advances by one, and the database refuses to close a sale whose totals, payments or invoice number disagree (8); malformed ids and absurd amounts are refused as faults (10); the change tender is chosen in a fixed order (11); the migrator takes a lock, detects missing or out-of-order files and normalises line endings (12); weak assertions fixed and the missing cases added (13).
- Not fixed: closing is not behind a security definer function, so the app login can still insert a SAVED sale directly (low). `app_role` is a cluster-wide role name (low). App-login refusals in tests come from grants; the owner tests are what prove the triggers.
- Results: 3 migrations apply to an empty database; typecheck clean; 147 tests passed, 0 failed (5 files).
- Mutation pass on the new logic in record.ts: 20 mutants, 19 killed first time; the survivor (request hash ignoring the lines) killed by a new assertion. Final 20 of 20.
- Note: migration 0003 would not apply to the old scratch database because review probes had left a cross-venue audit row in it, which is the fault the new foreign key exists to stop. The scratch database was recreated. No real data exists yet.
- Independent re-review of this commit: review 2 below.

## 2026-12-08, review 2 (independent)

- Reviewer: a second, separate reviewer agent, read-only, which had not seen the code before. Reviewed commit `2c8a6ad6caa128e654c05839772fa37709b0310a`.
- What it ran: typecheck, migrate and the 147-test suite (all passed); 14 return scenarios; idempotency probes with up to 20 concurrent duplicates; about 55 privilege statements as the application login; 32,121 values through the database rounding formula; migrator run 9 ways; 25 mutants of record.ts (15 killed, 10 survived).
- Financial verification: 3,000 sales, 13,548 lines, 6,813 ex-VAT conversions and 3,000 settlements against its own reference, plus 160 sales and 303 returns through the database. 0 mismatches.
- Verdict: APPROVE WITH FINDINGS. No critical or high. 4 medium, 7 low.
- Review 1 defects: 7 verified fixed, 4 partly fixed (returns, concurrent duplicate returns, grants, tests), 1 fixed by reading only.

## 2026-12-08, run 5 (same interactive session): fixes from review 2

- Worker: same builder session.
- Fixed: the tax rate is stored on each line and a return uses it (finding 1); a duplicate return that committed while waiting for the lock is replayed (3); the line and payment trigger locks the parent sale, and lines and payments are insert-only (4); the database checks every line against the product or the original line, including arithmetic and return limits, so a direct insert cannot post what closeSale would refuse (5); grants cut to what closing a sale needs (6); the close trigger takes the next invoice number itself, so the application cannot advance the sequence without a sale (7); a sale with payments cannot be voided (8); rounding in the database is integer and overflow-safe (9); ten surviving mutants now have tests (10); the provisioning script refuses reserved and owner names, runs in one transaction, keeps the password out of the server log and masks every occurrence (11); a stored sale that is not closed is not replayed (12).
- Accepted, not changed: each return rounds to cents on its own, so cumulative refunds can differ from the original by up to half a cent per return (finding 2). Lightspeed rounds each sale the same way (a return of two R40 items is recorded as 79.994 and paid as 79.99). Recorded in ASSUMPTIONS.md; to be confirmed in S6a.
- Not fixed: the provisioning script still sends the password as text in the statement (logging is suppressed for the transaction instead); `app_role` is a cluster-wide role name; no automated test for the migrator or the provisioning script.
- Results: 4 migrations (0004 applied over the existing scratch data and to an empty database); typecheck clean; 169 tests passed, 0 failed (5 files).
- Mutation pass on the reviewer's survivors and the new logic: 12 mutants, 11 killed first time; the survivor (request hash ignoring the original sale of a return) killed by a new test. Final 12 of 12.
- Independent review of this commit: review 3 below. REJECTED.

## 2026-12-08, review 3 (independent): REJECT

- Reviewer: a third, separate reviewer agent, read-only, new to the code. Reviewed commit `279123ca1b1edd01f6f060c2ca11dfc90e25aa7f`.
- What it ran: typecheck, migrate, the 169-test suite (all passed); 53 direct statements as the application login; definer and temporary-table attacks; two-connection isolation probes; three concurrency runs (40 sales, 10 returns, duplicates and competing returns: no deadlock, no gap, no over-return through closeSale); migrations 0001 to 0004 into a scratch schema; 25 mutants (15 killed, 10 survived).
- Financial verification: 9,514 comparisons between calc.ts and the database functions, 0 mismatches. closeSale itself behaved correctly throughout.
- Verdict: REJECT. The claim in run 5 that a direct insert by the application login cannot post what closeSale would refuse was false. 2 critical, 2 high, 2 medium, 5 low.
  - Critical: the application login could create temporary tables or views that the trigger functions read instead of the real tables, including inside the SECURITY DEFINER function, which let it run SQL as the owner and close sales at invented prices.
  - High: at repeatable read isolation the rules read a stale snapshot, allowing a sale to close ignoring a committed line and an original line to be returned twice. The definer function could be attached to the caller's own table to advance any register's invoice sequence.
- Correction to run 5: the statements "the application cannot advance the sequence without a sale" and "a direct insert cannot post what closeSale would refuse" were wrong when written.

## 2026-12-08, run 6 (same interactive session): fixes from review 3

- Worker: same builder session. Branch `fix/review-3-database-boundary`.
- Fixed in migration 0005: every function has a fixed search_path with pg_temp last, and the definer function names its tables with the schema (findings 1 and 2); the application login can no longer create temporary objects; EXECUTE on all functions is revoked from public and the definer function refuses to run for any table but public.sale (finding 4); sale, line and payment writes are refused at any isolation level other than read committed (finding 3); lines on a voided return no longer count against the original, in the trigger and in closeSale (finding 6).
- NOT fixed, for the next cycle, in this order:
  1. Finding 5 (medium): the database still accepts a direct insert for an inactive product, inactive payment type or inactive staff member, and has no rule on payment signs. Direct posting writes no audit event.
  2. Finding 7: `for share` then update of the same sale deadlocks when two connections work on one open sale. Must be solved before parked sales.
  3. Finding 8: migration 0004 backfilled today's tax rate onto old lines. No real data exists; add a check before any does.
  4. Finding 9: ten surviving reviewer mutants (replay of a non-closed sale, 100 percent discount, LIMIT boundary, return line rate, product and tax comparisons, a return naming a closed return, the share lock, the void check).
  5. Finding 11: a very large quantity times price overflows in the insert instead of returning out_of_range.
  6. The migration owner is a superuser in the workspace database. A production deployment must use a non-superuser owner.
  7. R2-2: confirm against Lightspeed whether several partial returns can refund more than was paid.
- Results: 5 migrations apply to an empty database; typecheck clean; 174 tests passed, 0 failed (5 files).
- Revert checks on a scratch database: 7 single reversions of the new protections (temporary privilege, both search paths, public execute, each of the three isolation guards). 7 of 7 made the suite fail.
- Independent review of this commit: PENDING. The first job of the next cycle is to have a new reviewer check this fix, with the same attacks review 3 used, before any new feature work.

## 2026-12-08, review 4 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `a9d625d3c706c1194`, launched by the hourly run 7 session, new to the code, read-only (worked in /tmp/review4). Reviewed commit `ebffa24` (run 6, migration 0005).
- What it ran: typecheck and the 174-test suite (passed); about 190 direct statements as the application login and 45 as the owner; about 75 two-connection isolation and return probes; 300 concurrent direct closes, 30 and 40 concurrent returns, 25 void-race rounds; 47 mutants plus a control, each on a fresh database.
- Review 3 findings: R3-1, R3-2, R3-3 and R3-4 verified fixed. R3-6 verified fixed for voided returns; an open return still reserves the quantity, as documented.
- Financial verification: its own reference in exact rational arithmetic, 6,000 random cases (4,132 sales, 1,868 returns, 17,808 lines). calc.ts: 71,616 comparisons, 0 mismatches. closeSale and stored rows: 95,808 comparisons, 0 mismatches. Invoices 1 to 6000 with no gap or repeat.
- Reviewer mutants: 47 eligible, 42 killed, 5 survived (one already known under R3-9).
- New findings: N1 medium (the per-schema default privilege revoke in 0005 stored nothing, so a later function would be executable by everyone); N2 low (a copy of the database made with `create database ... template` loses the temporary-object revoke); N3 low (a voided or open sale can store invented totals); N4 low (direct posting accepts any dates); N5 low (the application login can stall returns and the migrator with advisory locks); N6 low (two functions read `sale` without the schema); N7 low (four new surviving mutants).
- Confirmed still open as documented: R3-5, R3-7, R3-8, R3-OWNER. Of the ten R3-9 mutants only one was re-run (still survives). R3-11 not reproduced through closeSale.
- Not checked by the reviewer: prepared transactions (disabled on the server), dump and restore for N2, R2-2, the two scripts beyond running them.

## 2026-12-08, run 7 (first hourly run): fixes from review 4

- Worker: hourly scheduled session `session_01PiasTryn5vZH2FHeAo2phx`. One builder. Branch `fix/review-4-default-privileges`, commit `25db328e6dec458468db3177971b3d7f906da63a`.
- Lightspeed access: none. No `LS_PERSONAL_TOKEN`, and the plain request to the store was refused by the workspace network (host not allowed). No parity row could be verified. Nothing in this slice depended on Lightspeed behaviour.
- Baseline before work, commit `ebffa24`: `npm ci`, `npm run typecheck` clean, `npm run migrate` 5 applied, `npm test` 174 passed, 0 failed (5 files). PostgreSQL 16, Node 22.23.5.
- Branches reviewed: only `develop` and `fix/review-3-database-boundary` exist on the remote and both pointed at `ebffa24`. No failures or reverts to note.
- Slice (backlog V1, then review 4 findings N1, N6, N7): migration 0006 revokes the default EXECUTE on functions for the owner role with no schema named, refuses to run as a role that does not own the tables, and replaces sale_must_start_saved and sale_child_refuse_when_final with `public.sale` named in full. New file tests/database_boundary.db.test.ts, written first: 4 of its first 10 tests failed before the migration (3 for the intended reason, 1 from a fault in the test, corrected).
- Results: 6 migrations apply to an empty database and over the existing one; typecheck clean; 190 tests passed, 0 failed (6 files), three runs in a row.
- Mutation pass (builder): 19 mutants, each on a fresh database: 6 on migration 0006's protections, the 5 reviewer survivors plus 2 variants, 6 on the replaced function bodies. 15 killed first time. 4 survivors (void keeping an invoice number, the parent share lock, a return naming a return at the database, a sale inserted with totals) each killed by a new test. Final 19 of 19. Not counted: removing the two `revoke execute` lines in 0006 is equivalent, and the owner guard cannot be exercised with one role.
- Correction: the builder's mutation harness assumed default privileges are stored for the whole cluster and ran `alter default privileges` in the `postgres` maintenance database of the workspace. Review 5 showed they are stored per database. The statement there did nothing useful and affected no result; the workspace is disposable.
- Not fixed in this slice: N2, N3, N4, N5 (see backlog V2 and V3).

## 2026-12-08, review 5 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `a800844036b2541d4`, a different agent from review 4, new to the code, read-only (worked in /tmp/review5). Reviewed commit `25db328e6dec458468db3177971b3d7f906da63a`.
- What it ran: typecheck and the 190-test suite at start and end (passed); 18 routine-creation probes (functions, procedures, aggregates, two schemas, clean and upgraded databases); 4 ownership scenarios; 3 copy scenarios; about 75 attack statements as the application login; 44 mutant runs each on a fresh database; the new test file 50 times (25 idle, 25 under CPU load): 50 passed.
- N1 verified fixed (and it reproduced N1 on a 5-migration database). N6 verified fixed: the only body changes are the schema name and the search_path clause; owners, ACLs, triggers unchanged. All five N7 mutants now killed.
- Migration 0006 over a database with 88 sales: row counts and a checksum of every sale row identical before and after. Re-running the migrator is a no-op.
- Reviewer mutants over 0006: 32 eligible, 22 killed, 10 survived, 7 of which change real behaviour (F4).
- Findings, all low: F1 default privileges are per database, so a second database has the protection only after 0006 runs in it (it does survive template copy and dump and restore); F2 the owner guard is checked once inside 0006, nothing checks later migrations run as the owning role; F3 the schema-name test is a regex tripwire that misses 15 of 21 unqualified forms it was given and has false positives on message text; F4 seven surviving mutants (insert as VOIDED, insert with invoice number, insert with sale date, deleting a line from an open sale twice, `security definer` added to either replaced function); F5 the default also withholds EXECUTE on functions a later extension creates; F6 a comment says four mutants where there are five.
- Nothing critical, high or medium. No regression from 0006 in the repeated review 3 attacks.

## 2026-12-08, run 7 close

- Merged `fix/review-4-default-privileges` into `develop` after review 5. Pushed both.
- Claimed, under review: nothing. Every boundary statement above is a reviewer's observation.
- Parity rows changed: 9a evidence updated (settling independently verified by review 4's reference, 0 mismatches). No status changes; 0 rows verified against Lightspeed because this run had no Lightspeed access.
- Next run should do first, in this order:
  1. Review 5's findings are tests and one migrator check, with no reviewed fix outstanding. Do V2 as the slice: tests for the seven F4 survivors, a check in scripts/migrate.mjs that the connected role owns public.sale before every file (F2), a catalog test that only sale_refuse_change_when_final is a definer function, and fix the F6 comment. Then R3-5 with N3 and N4 (database rules for inactive product, payment type and staff, payment signs, totals on open and voided sales, dates). Get a new reviewer for it.
  2. Check Lightspeed access first (ENVIRONMENT.md). If the store is still refused by the network, say so again in the ledger: parity rows cannot move to verified from an hourly run until the host is allowed or a token is provided in the environment.

## 2026-12-08, run 8 (second hourly run): review 5 findings F2, F4, F6

- Worker: hourly scheduled session `session_01PiasTs4c4SDNtoJ6NxGWKn`. One builder. Branch `fix/review-5-tests-and-migrator-owner`, commit `74050cdebca62c6e3e97d06f33aac6a59188f891`.
- Lightspeed access: none. `LS_PERSONAL_TOKEN` not set; the plain request to the store returned no HTTP response (curl code 000). No parity row could be verified. Nothing in this slice depended on Lightspeed behaviour, so no reference note was added.
- Baseline before work, commit `cac43b9`: `npm ci`, `npm run typecheck` clean, `npm run migrate` 6 applied to an empty database, `npm test` 190 passed, 0 failed (6 files). PostgreSQL 16.15, Node 22.23.5.
- Branches reviewed: `develop`, `fix/review-3-database-boundary`, `fix/review-4-default-privileges`. Both fix branches are merged; no failures or reverts.
- Slice (backlog V2, first part):
  - F4: tests/review5.db.test.ts, 12 tests: a sale inserted as VOIDED, as CLOSED, with an invoice number or with a sale date is refused by the trigger (owner connection, message and code matched); a line or payment of an open sale can be deleted and is gone; of a closed or voided sale it cannot; exactly one function in public is a definer function. Written first; 11 passed at once as expected of tests for surviving mutants, 1 failed from a fault in the test (a column that does not exist), corrected. Their value was then measured by mutation, below.
  - F2: scripts/migrate.mjs checks before every unapplied file that the connected role owns public.sale and refuses the file otherwise. `MIGRATIONS_DIR` points the migrator at another directory, for tests. tests/migrator.db.test.ts, 4 tests, runs the migrator as a child process on its own database; 3 of 4 failed before the change, for the intended reason.
  - F6: comment corrected.
  - No migration added or changed.
- Results: typecheck clean; 206 tests passed, 0 failed (8 files), three runs in a row.
- Mutation pass (builder), 15 eligible, 15 killed first time, plus two controls that passed. Nine on the two function bodies of migration 0006, each applied to a fresh database with the full suite (the seven F4 mutants, plus a voided parent treated as open, plus only CLOSED refused on insert). Six on the migrator check, each in a copy of the repo (check removed, inverted, first file only, wrong table, `true as mine`, MIGRATIONS_DIR ignored).
- Claimed, under review at the time of the commit: that the migrator can no longer create a function PUBLIC can execute. Review 6 broke this claim. See below.

## 2026-12-08, review 6 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `ae08ef597953fa8c6`, launched by the run 8 session, new to the code, worked in a clone at /tmp/review6 with its own databases and roles. Reviewed commit `74050cdebca62c6e3e97d06f33aac6a59188f891`.
- What it ran: typecheck (clean) and the full suite on a fresh database (206 passed); each new test file 10 times (all passed); nine migrator attack scenarios with catalog queries; 44 mutants, each on a fresh copy and a fresh database; an em dash scan (none).
- F4 verified fixed: all seven mutants re-run and killed by tests/review5.db.test.ts. F6 verified fixed.
- F2 NOT closed. Finding 1 (medium, R6-1): after `reassign owned` or `alter table public.sale owner to`, the new owner passes the check, has no pg_default_acl entry, and a function created by a migration is executable by PUBLIC; the application login called it. Finding 2 (low, R6-2): a file that does `set role`, creates a function and resets the role has the same result.
- Other findings, all low: R6-3 two real surviving mutants of the check (lookup without `public.`; session_user for current_user); R6-4 the migrator test needs a superuser, creates a superuser login, and leaks it, its database and a temp directory when killed hard; R6-5 the check is skipped when public.sale does not exist and the migrator uses unqualified names (predates this run); R6-6 an error message names db/migrations when MIGRATIONS_DIR is set.
- Reviewer mutants: migrator 17 eligible, 14 killed, 3 survived (2 real, 1 contrived). Migration 0006 bodies 27 eligible, 24 killed, 3 survived, all equivalent in outcome. Total 44 eligible, 38 killed.
- Behaved correctly under attack: a member of the owning role without SET ROLE is refused; with `options=-c role=<owner>` it is accepted and the function is withheld from PUBLIC; a non-superuser owner migrates an empty database and gets the default; MIGRATIONS_DIR keeps the missing-file, ordering and changed-file refusals.
- Not checked by the reviewer: the window between the owner check and BEGIN; the wrong-password message; CI on GitHub.
- Note: the reviewer ran `pkill -9` on a pattern matching any vitest worker. The builder had no suite running at the time. It reported the cluster left with only gonzos_test and the three expected roles.

## 2026-12-08, run 8 close

- Merged `fix/review-5-tests-and-migrator-owner` into `develop` after review 6. The merged code is the reviewed commit; only records were added after it. The review's findings are NOT fixed in this run, so there is no unreviewed fix in `develop`. Pushed both.
- Correction to this run's claim: the owner check narrows F2 but does not close it. F2 is recorded as partly fixed and carried by R6-1.
- Parity rows changed: none. 0 rows verified against Lightspeed; this run had no Lightspeed access.
- Playbook: rule 17 added (a guard checks the property that matters, and asserts the outcome where it can).
- Next run should do first, in this order:
  1. Check Lightspeed access (ENVIRONMENT.md) and record the result.
  2. V2b: fix R6-1 and R6-2 test first. In scripts/migrate.mjs, inside each file's transaction after the file's SQL, refuse to commit if any function in public is executable by PUBLIC; before the file, require the current role's pg_default_acl entry (namespace 0, functions, no PUBLIC execute) once public.sale exists. Reproduce both of review 6's cases as tests (reassign owned to a role with no default; `set role` inside a file). Add tests that kill the two R6-3 mutants. Fix R6-4 (no superuser login left behind, child timeout, honest header) and R6-6. Mutation pass, then a new reviewer, briefed to kill only its own process ids.
  3. Only then V2c (R3-5 with N3 and N4).

## 2026-12-08, run 9 (third hourly run): review 6 findings R6-1, R6-2, R6-3, R6-4, R6-6

- Worker: hourly scheduled session `session_01PiasTqXLqj9YnQ1Gou1Ggx`. One builder. Branch `fix/review-6-migrator-asserts-outcome`, commit `6fef3a669468c5e3101d7163c2e5e32e5440d99e`.
- Lightspeed access: none. `LS_PERSONAL_TOKEN` not set; the plain request to the store returned no HTTP response (curl code 000). Third hourly run without access. No parity row could be verified. Nothing in this slice depended on Lightspeed behaviour, so no reference note was added.
- Baseline before work, commit `7d4ff24`: `npm ci`, `npm run typecheck` clean, `npm run migrate` 6 applied to an empty database, `node scripts/provision-app-login.mjs`, `npm test` 206 passed, 0 failed (8 files). PostgreSQL 16, Node 22.23.5.
- Branches reviewed: `develop`, `fix/review-3-database-boundary`, `fix/review-4-default-privileges`, `fix/review-5-tests-and-migrator-owner`. All three fix branches are merged; no failures or reverts. Open work was review 6's findings (backlog V2b), so nothing new was started.
- Measured first: applying the migrations one file at a time to fresh databases, the count of functions executable by PUBLIC is 1, 3, 6, 8, 0, 0 after files 0001 to 0006, and the pg_default_acl entry appears with 0006. So the new checks start at migration 0006, named in the script.
- Slice (backlog V2b), tests written first:
  - R6-1: once 0006_default_privileges.sql is applied, scripts/migrate.mjs requires before every file that the current role has a pg_default_acl entry for functions, global, without EXECUTE for PUBLIC.
  - R6-2: from 0006 on, inside each file's transaction after its SQL, the migrator rolls the file back if any function outside pg_catalog and information_schema is executable by PUBLIC, and names the functions.
  - R6-3: tests for the lookup of `public.sale` (a decoy sale table first on the search_path) and for current_user (a member that has taken the owning role is accepted; the owner's login acting as another role is refused).
  - R6-4: the migrator test creates plain logins only (a test reads the role attributes back), uses the admin connection as the superuser that does not own the tables, gives the child process a 30 second timeout, and its header says what it needs and what a hard kill leaves.
  - R6-6: the missing-file message names the directory that was read.
  - tests/migrator.db.test.ts went from 4 tests to 19. Against the unchanged migrator 9 of the new tests failed for the intended reason; 1 failed from a fault in the test (it revoked CREATE from the no-op role, and the migrator's `create table if not exists` needs it), corrected by removing the revoke. The four tests of the parent commit are all still there with the same or stronger assertions (confirmed by review 7).
  - No migration added or changed.
- Results: typecheck clean; 221 tests passed, 0 failed (8 files); the full suite was run four times.
- Mutation pass (builder) on scripts/migrate.mjs, each mutant in a copy of the repo with tests/migrator.db.test.ts: 22 eligible, 21 killed first time, 1 survived (a pg_default_acl entry that still grants PUBLIC was accepted; the test meant for it deleted the entry instead of leaving one). Test added; 22 of 22 killed on the re-run, control passed.
- Claimed, under review at the time of the commit: that no file can commit while a function is executable by PUBLIC. Review 7 broke the general claim. See below.

## 2026-12-08, review 7 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `ae6cd2aac6834f033`, launched by the run 9 session, new to the code, worked in a clone at /tmp/review7 with its own databases and roles (prefix rv7_). Reviewed commit `6fef3a669468c5e3101d7163c2e5e32e5440d99e` against `7d4ff24`.
- What it ran: typecheck (clean); the full suite on a fresh database (221 passed, 0 failed); tests/migrator.db.test.ts 12 times in a row (19 passed each time, nothing left behind); about 25 hand attacks with plain-login roles, each on a freshly migrated database, with catalog queries; 27 of its own mutants; an em dash scan (none).
- R6-1 verified fixed (reassign owned; alter table owner; 0006 recorded but the entry removed). A new owner that has its own default is accepted and what it creates is withheld. R6-2 verified for the stated case. R6-3, R6-4, R6-6 verified.
- The outcome check is NOT complete. Findings: R7-1 (medium) a file containing COMMIT leaves the function committed while the migrator says "not applied"; R7-2 (medium) a deferred constraint trigger grants at commit after the check, exit 0; R7-3 (low to medium) a hostile `=` operator on the search_path blinds the check; R7-4 (low) a function in pg_catalog is excluded by schema name; R7-5 (low) an installed extension, or another session's temporary function, stops every migration; R7-6 (low) two real surviving mutants; R7-7 (low) test timeout ordering, one temp file outside cleanup, order-dependent tests. All of R7-1 to R7-4 need an unusual or hostile migration file; the reviewer verified the application login cannot trigger any of them (no temp objects, no create).
- Reviewer mutants: 27 eligible, 24 killed, 3 survived (1 equivalent, 2 real: R7-6).
- Legitimate use checked: fresh database migrated by a non-superuser owner; member with `options=-c role=<owner>`; no-op re-runs.
- Not checked by the reviewer: event triggers; `prepare transaction` in a file; `set session authorization`; dump and restore; template copies; the builder's 22 mutants; R6-5, N2, R3-5.
- The reviewer dropped its databases and roles and left the builder's database untouched.

## 2026-12-08, run 9 close

- Merged `fix/review-6-migrator-asserts-outcome` into `develop` after review 7. The merged code is the reviewed commit; only records were added after it. Review 7's findings are NOT fixed in this run, so there is no unreviewed fix in `develop`. Pushed both.
- Correction to this run's claim and to the header of scripts/migrate.mjs: check 3 is not "the outcome itself" for every file. It holds for files that do not end the transaction, defer work to commit or change the search_path. The header is corrected with the fix (V2d), so that the code in `develop` stays the reviewed commit.
- Parity rows changed: none. 0 rows verified against Lightspeed; this run had no Lightspeed access.
- Playbook: rule 17 changed (what runs after the check, what can end the transaction, the guard's own search_path).
- Next run should do first, in this order:
  1. Check Lightspeed access (ENVIRONMENT.md) and record the result.
  2. V2d, test first, one slice: R7-1 (after the file's SQL, require the migrator's own transaction is still open, for example a transaction-local marker set after BEGIN; report truthfully), R7-2 (`set constraints all immediate` before the check, and the same check after COMMIT and at every start, including the no-op path, with a non-zero exit), R7-3 (forced pg_catalog search_path and `operator(pg_catalog.=)` in HOLDS_DEFAULT and OPEN_TO_PUBLIC), R7-4 (oid below 16384 instead of schema names). Reproduce each of review 7's four routes as a test. Then R7-6 (procedure and aggregate; two files with the default lost between them) and R7-7. Decide R7-5 and write it in ASSUMPTIONS.md. Correct the migrator header. Mutation pass, then a new reviewer, briefed to prefix its roles and kill only its own process ids.
  3. Only then V2c (R3-5 with N3 and N4).

## 2026-12-08, run 10 (fourth hourly run): review 7 findings R7-1 to R7-7

- Worker: hourly scheduled session `session_01PiasTpY2VFF5nnDEo6hXBJ`. One builder. Branch `fix/review-7-migrator-transaction-and-commit`, commit `6aa4aef9a9b066369f3e5b218851d41b99398190`.
- Lightspeed access: none. `LS_PERSONAL_TOKEN` not set; the plain request to the store returned no HTTP response (curl code 000). Fourth hourly run without access. No parity row could be verified. Nothing in this slice depended on Lightspeed behaviour.
- Baseline before work, commit `75aac0e`: `npm ci`, `npm run typecheck` clean, `npm run migrate` 6 applied to an empty database, `node scripts/provision-app-login.mjs`, `npm test` 221 passed, 0 failed (8 files). PostgreSQL 16, Node 22.23.5.
- Branches reviewed: `develop` and the four fix branches (review 3 to review 6). All merged; no failures or reverts. Open work was review 7's findings (backlog V2d), so nothing new was started.
- Measured first, on a scratch database: after `set constraints all immediate`, a deferred trigger that runs `set constraints all deferred` and queues a second trigger still fires at COMMIT. So work at commit can only be detected afterwards. Another login cannot call a function in another session's temporary schema. A function a superuser creates in pg_catalog has an oid of 16384 or more; no function below 16384 is outside pg_catalog and information_schema.
- Slice (backlog V2d). The fix was drafted, stashed, and the new tests run against the unchanged migrator first: 35 tests, 14 failed. 12 failed because the old migrator let the route through or said the wrong thing; 2 (procedure, aggregate) failed only on the schema-qualified name in the message, because the old migrator already refused them.
  - R7-1: a transaction id is taken after BEGIN and compared after the file's SQL. A file that ends the transaction is reported as not recorded and possibly committed, with any routine now open named; exit 1.
  - R7-2: the record is inserted, then `set constraints all immediate`, then the check, then COMMIT. The check runs again after COMMIT (reported as "IS applied and recorded", exit 1) and at every start, including with nothing to apply ("nothing applied", exit 1).
  - R7-3: the guard queries run under `set local search_path = pg_catalog` and name every table, function, type and operator with its schema.
  - R7-4: system functions are told apart by oid below 16384.
  - R7-5: decided (ASSUMPTIONS.md): other sessions' temporary functions are left out; extensions are not allowed for.
  - R7-6: tests for a procedure, an aggregate, and the default lost between two files.
  - R7-7: child timeout 15 s, below the 20 s test timeout, and a kill is reported as a hung migrator; every test builds its own scratch database; the held file sits in a directory in the cleanup list; the 5 plus 1 expectation is written out.
  - R6-5 in part: `public.schema_migrations` is schema-qualified.
  - The migrator header now lists six checks and says what is not claimed.
  - No migration added or changed. tests/migrator.db.test.ts went from 19 tests to 35.
- Results: typecheck clean; 237 tests passed, 0 failed (8 files).
- Mutation pass (builder) on scripts/migrate.mjs, each mutant in a copy with tests/migrator.db.test.ts, four at a time: 29 eligible, 25 killed, 4 survived, control passed. Survivors: 1 equivalent (the explicit rollback after an ended transaction is also done by the catch); 3 redundant layers (unqualified operators with the search_path still forced; the owner check not guarded; the default check not guarded). Both layers off together is killed. Two further pairs (unqualified operators with one unguarded pre-file check) were run and also survive: a real test gap, carried to V2e. No test was added for the survivors in this run.
- Claimed, under review at the time of the commit: that the routes of R7-1 to R7-4 are closed and that the migrator's messages match what happened.

## 2026-12-08, review 8 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `ad39f942a38d2cfae`, launched by the run 10 session, new to the code, worked in a clone at /tmp/review8 with its own databases and roles (prefix rv8_). Reviewed commit `6aa4aef9a9b066369f3e5b218851d41b99398190` against `75aac0e`.
- What it reported running: typecheck (clean); the full suite on its own database (237 passed, 0 failed); tests/migrator.db.test.ts 5 times in a row (35 passed each time); its own reproductions of R7-1 to R7-7 with a plain-login owner and catalog queries; 16 of its own mutants; an em dash scan (none).
- R7-1 to R7-7 all verified fixed. The trigger that defers again still commits an open function, reported "IS applied and recorded" with exit 1, and the next run refuses: the stated residual.
- "No route found to exit 0 with a routine open to PUBLIC at exit."
- Test comparison with the parent: every assertion survives at equal or greater strength. Two notes: the no-op test no longer asserts that zz_late_two does not exist (there is no such file in the test any more); `expect(r.timedOut).toBe(false)` can no longer fail (R8-6).
- New findings, all low: R8-1 the record insert is not verified (a rule or BEFORE trigger on schema_migrations gives "1 applied", exit 0, no row); R8-2 a file that commits and then errors is reported only as the error; R8-3 "NOT recorded" is untrue if the file inserted its own row before its COMMIT; R8-4 design limit: a trigger left by a file can grant on a later write by another role; R8-5 the no-op needs CREATE on the schema (known).
- Reviewer mutants: 16 eligible, 15 killed, 1 survived (unqualified operators; redundant with the forced search_path).
- Not checked by the reviewer: PREPARE TRANSACTION (max_prepared_transactions is 0), event triggers, DISCARD, set session authorization, extensions, concurrent sessions, COPY.
- The reviewer dropped its databases and roles. It saw 329 zz_migrator databases and 114 zz roles in the cluster, not its own. They were the builder's, left by the parallel mutant runs; cause not established (R8-6). The builder dropped them after the review.

## 2026-12-08, run 10 close

- Merged `fix/review-7-migrator-transaction-and-commit` into `develop` after review 8. The merged code is the reviewed commit; only records were added after it. Review 8's findings are NOT fixed in this run, so there is no unreviewed fix in `develop`. Pushed both.
- Correction to this run's claim: the routes of R7-1 to R7-4 are closed as far as review 8 could find, but "the messages match what happened" is not true in three cases (R8-1 to R8-3). The migrator header does not yet state the R8-4 limit.
- Parity rows changed: none. 0 rows verified against Lightspeed; this run had no Lightspeed access.
- Playbook: rule 18 added (every word a guard prints about the outcome is read back from the database first).
- Next run should do first, in this order:
  1. Check Lightspeed access (ENVIRONMENT.md) and record the result.
  2. V2e, test first, one small slice: R8-1 (rowCount 1 or read the row back before COMMIT), R8-2 (transaction id compared in the catch path), R8-3 (read public.schema_migrations before wording "not recorded"), R8-4 (header), R8-6 (dead assertion; find why scratch databases stay behind when four copies of the migrator tests run at once; explicit afterAll timeout), and tests for the two surviving mutant pairs. Mutation pass one copy at a time or with a count of `zz_` databases afterwards. New reviewer.
  3. Only then V2c (R3-5 with N3 and N4). The migrator has now had five fix rounds; after V2e, if the next review finds only low findings again, record them and move to V2c rather than a sixth round first.

## 2026-12-08, run 11 (fifth hourly run): review 8 findings R8-1 to R8-4 and R8-6

- Worker: hourly scheduled session `session_01PiasTtnKpz6Ue4X1rarztg`. One builder. Branch `fix/review-8-migrator-record-and-messages`, commit `b32c4036d0e58cc21cf4765c44e31fb3665a0669`.
- Lightspeed access: none. `LS_PERSONAL_TOKEN` not set; the plain request to the store got no HTTP response (curl code 000), and the workspace egress proxy reported that it refused the host with HTTP 403. Fifth hourly run without access. No parity row could be verified. Nothing in this slice depended on Lightspeed behaviour.
- Baseline before work, commit `2110378`: `npm ci`, `npm run typecheck` clean, `npm run migrate` 6 applied to an empty database, `node scripts/provision-app-login.mjs`, `npm test` 237 passed, 0 failed (8 files). PostgreSQL 16, Node 22.23.5.
- Branches reviewed: `develop` and the five fix branches (review 3 to review 7). All merged; no failures or reverts. Open work was review 8's findings (backlog V2e), so nothing new was started.
- Measured first (R8-6), on the parent commit with the cluster at its default settings: one copy of tests/migrator.db.test.ts, 35 passed in 13 s, nothing left behind. Four copies at once: all 140 tests passed, two of the four runs failed with "Hook timed out in 10000ms" in afterAll, and 1 `zz_` database and 6 `zz_` roles were left. Cause established: the cleanup hook was cut off at vitest's default.
- Slice (backlog V2e). Tests first: 12 new tests run against the unchanged migrator, 9 failed and 3 passed (an ordinary failure, and the two operator tests, which cover behaviour that was already right and only a pair of mutants breaks). One test was rewritten before the fix because its fixture was wrong (a rule that recursed); a 13th test (a deferred trigger that removes the record) was added with the fix.
  - R8-1: after the record is inserted and deferred triggers are made to run, the record is read back (this name, this checksum, one row); otherwise "not applied" and a rollback. It is read back again after the commit; a record gone by then is reported as applied and not recorded, exit 1.
  - R8-2: a savepoint under a random name is taken before the file. On an error the migrator rolls back to it and compares the transaction id; if the savepoint or the transaction is gone, the message carries the error, whether the migrator's transaction was committed (`pg_xact_status`), whether a record is there, and what is open to PUBLIC.
  - R8-3: both ended-transaction messages read public.schema_migrations before saying recorded or not.
  - R8-4: the header states the limit (something a file leaves that acts on a later write by another role) under what is not claimed.
  - R8-6: dead `timedOut` assertion and field removed; afterAll has a 180 s timeout and one connection for all drops.
  - Paired mutants of run 10: two tests with a hostile operator first on the migrating role's own search_path (name = name always true against the owner check; oid = oid matching any role against the default check).
  - `set constraints all immediate` now runs for every file, not only from migration 0006 on.
  - No migration added or changed. tests/migrator.db.test.ts went from 35 tests to 48.
- Results: typecheck clean; 250 tests passed, 0 failed (8 files).
- Mutation pass (builder) on scripts/migrate.mjs, each mutant in a copy with tests/migrator.db.test.ts, four at a time: 25 eligible, 23 killed, 2 survived, control passed. Survivors: the transaction id comparison after a successful rollback to the random savepoint (equivalent in practice, R9-3); unqualified operators alone (redundant with the forced search_path, known). Both run 10 pairs are killed. After the pass: 0 `zz_` databases, 0 `zz_` roles, no hook timeout in any of the 26 runs.
- Claimed, under review at the time of the commit: that the migrator's words about a file match the database on the routes of R8-1 to R8-3.

## 2026-12-08, review 9 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `aa56317a60cf2e12c`, launched by the run 11 session, new to the code, worked in a clone at /tmp/review9 with its own databases and roles (prefix rv9_). Reviewed commit `b32c4036d0e58cc21cf4765c44e31fb3665a0669` against `2110378`.
- What it reported running: typecheck (clean); the full suite on its own database (250 passed, 0 failed); tests/migrator.db.test.ts 7 times unmutated, 4 of them at once (48 passed each time); its own reproductions of R8-1 to R8-3 as a non-superuser owner; honest files (a deferred foreign key, savepoints) unchanged in behaviour; no-op and changed-file refusal unchanged; 16 of its own mutants; an em dash scan of the diff (none); a comparison of removed test lines (only the dead assertion).
- R8-1, R8-2, R8-3, R8-4, R8-6 and both paired-mutant tests: verified fixed. For R8-6 it saw 0 databases and 0 roles left after four copies at once and after its mutant batches; it did not reproduce the leftover on the parent, so the cause rests on the builder's measurement above.
- New findings: R9-1 (medium) exit 0 "1 applied" with a record only the migrator's session can see, by row level security tied to the backend pid or by a view with an INSTEAD OF trigger in place of the table; the next run then tries to apply the file again and fails. R9-2 (low) the post-commit message is untrue when the record is changed at commit instead of removed. R9-3 (low) the transaction id comparison on the error path is untested (equivalent in practice). Not a regression from the parent in any of the three.
- Reviewer mutants: 16 eligible, 14 killed, 2 survived (isMine with one or more rows, equivalent because name is the primary key; the comparison of R9-3).
- Not run by the reviewer: PREPARE TRANSACTION (max_prepared_transactions is 0; recorded as R9-4, unknown), files run by a superuser, a connection killed inside a file.
- The reviewer dropped its databases and roles and ran over its 12 minute budget (about 8 minutes of tool time reported by the harness).

## 2026-12-08, run 11 close

- Merged `fix/review-8-migrator-record-and-messages` into `develop` after review 9. The merged code is the reviewed commit; only records were added after it. Review 9's findings are NOT fixed in this run, so there is no unreviewed fix in `develop`. Pushed both.
- Correction to this run's claim: the migrator's words match the database on the routes review 8 named. "1 applied" is still untrue to a later run on the two routes of R9-1, and one post-commit sentence is untrue on the route of R9-2.
- Open defects after this run: 3 medium, 13 low, 2 unknown; no critical or high.
- Parity rows changed: none. 0 rows verified against Lightspeed; this run had no Lightspeed access.
- Playbook: rule 18 changed (a read-back by the writing session is evidence only for that session; check the thing read is the plain table, and read from a second connection in the test).
- Next run should do first, in this order:
  1. Check Lightspeed access (ENVIRONMENT.md) and record the result.
  2. V2f, test first, one small slice: R9-1 (a structure check of public.schema_migrations under the forced search_path, inside the file's transaction and after the commit; review 9's two files as tests, each also read from a second connection as the owner), R9-2 (post-commit wording for a changed record), R9-3 (one comment). Mutation pass four at a time is safe now. New reviewer.
  3. Then V2c (R3-5 with N3 and N4), whatever that review finds, unless it finds a medium or worse: this was the sixth migrator round and the reach of each new finding has shrunk to hostile migration files, which a person reviews before they are applied.

## 2026-12-08, run 12 (sixth hourly run): review 9 findings R9-1 to R9-3

- Worker: hourly scheduled session `session_01PiasTptrs4AWLbZ124pSMb`. One builder. Branch `fix/review-9-migrator-record-table-structure`, commit `9652397021ea927358595a325eb738c692b47003`.
- Lightspeed access: none. `LS_PERSONAL_TOKEN` not set; the plain request to the store got no HTTP response (curl code 000). Sixth hourly run without access. No parity row could be verified. Nothing in this slice depended on Lightspeed behaviour.
- Baseline before work, commit `4f7bfef` (develop): `npm ci`, `npm run typecheck` clean, `npm run migrate` 6 applied to an empty database, `node scripts/provision-app-login.mjs`, `npm test` 250 passed, 0 failed (8 files). PostgreSQL 16, Node 22.23.5.
- Branches reviewed: `develop` and the last five fix branches (review 4 to review 8). All merged; no failures or reverts. Open work was review 9's findings (backlog V2f), so nothing new was started.
- Slice (backlog V2f). Tests first: 17 new tests run against the unchanged migrator, 16 failed and 1 passed (the honest file, as intended).
  - R9-1: check 6. The migrator reads what public.schema_migrations is from the catalog under the forced search_path: an ordinary permanent table, the same oid the run started with, owned by the migrating role, no row level security (on at all, forced or not), no rule, no trigger of any kind, name its primary key. At every start before the list of applied files is read (owner not compared there); before each file ("not applied, the file was not run"); inside the file's transaction after the read-back ("not applied", rolled back, reported together with anything open to PUBLIC so neither hides the other); after the commit ("IS applied ... no longer the plain table"). Both of review 9's files are tests, each read from a second connection as the owner.
  - R9-2: after the commit a record with another checksum is worded as changed (the next run refuses the file), a missing one as missing.
  - R9-3: comment in the code that the transaction id comparison is defence in depth.
  - Found by this run's mutants and fixed in the slice: a record table dropped at the commit gave a raw "relation does not exist" with no word that the file is applied; it is now "IS applied, but its record cannot be read". The `indisvalid` condition on the key was removed (no way found to make it matter; one condition less that no test tells apart).
  - No migration added or changed. tests/migrator.db.test.ts went from 48 tests to 69.
  - One existing test (a trigger on the record that grants) failed against the first version of the fix because the new refusal came before the PUBLIC one. The test was not changed; the migrator now reports both.
- Results at the merged commit: typecheck clean; 271 tests passed, 0 failed (8 files).
- Mutation pass (builder) on scripts/migrate.mjs, each mutant in a copy with tests/migrator.db.test.ts, four at a time, control passed. First batch: 5 survivors of 28 run (a unique index that is not the primary key; an invalid key; the oid not compared before a file; the oid and the owner not compared after the commit; a missing table not reported). Three tests added (swap, change of owner and drop at the commit) and one case (unique index); the invalid key condition removed. Final on the committed code: 33 eligible, 32 killed, 1 survived (the oid comparison before a file: redundant inside one run with the same comparison at the start and after each commit; it only matters if another session swaps the table between two files, which no test does).
- A mistake of this run: the first mutant batch ran in the foreground, hit the 10 minute tool limit and was killed, leaving 142 `zz_` databases and 12 roles. Dropped by hand; 0 and 0 afterwards. The second batch ran in the background and left none.
- Claimed, under review at the time of the commit: that "applied" is only printed when the record is in a plain table every session reads.

## 2026-12-08, review 10 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `a1e05567c934ddcbe`, launched by the run 12 session, new to the code, worked in a clone at /tmp/review10 with its own databases and roles (prefix rv10_). Reviewed commit `9652397021ea927358595a325eb738c692b47003` against `4f7bfef`.
- What it reported running, as a non-superuser owner: both R9-1 routes (exit 1, "not applied", rolled back, second connection unchanged); R9-2 (worded as changed; next run said changed after it was applied); honest use (6 files on a fresh database, no-op run, a member login with `-c role=<owner>`, the member without the option refused as before); tests/migrator.db.test.ts (69 passed); the test diff (only the header comment line removed); 9 of its own mutants.
- R9-1 (both routes), R9-2, R9-3: verified fixed.
- New findings, none a regression from the parent: R10-1 (medium) a temporary table that inherits from public.schema_migrations, created and filled at the commit, shows the record to the migrator session only: exit 0, "1 applied", second connection sees no record, the next run fails. R10-2 (low) records of earlier files deleted at the commit are not detected (the header says so). R10-3 (low) a role change at the commit makes the report say the record cannot be read when it is stored. R10-4 (unknown, by reading) the post-commit structure and PUBLIC reads are not in a try.
- Reviewer mutants: 9 eligible, 9 killed, 0 survived.
- Not run by the reviewer: PREPARE TRANSACTION (R9-4), mutants on the start check, rules, key and relkind checks, the full suite and typecheck, superuser-only attacks.
- The reviewer reported dropping its databases and roles; tool time about 8 minutes by the harness.

## 2026-12-08, run 12 close

- Merged `fix/review-9-migrator-record-table-structure` into `develop` (merge `3651924`) after review 10. The merged code is the reviewed commit; only records were added after it. Review 10's findings are NOT fixed in this run, so there is no unreviewed fix in `develop`. Pushed both.
- Correction to this run's claim: "applied" is still untrue to a later run on the route of R10-1 (a temporary inheritance child at the commit).
- Open defects after this run: 3 medium, 13 low, 3 unknown; no critical or high.
- Parity rows changed: none. 0 rows verified against Lightspeed; this run had no Lightspeed access.
- Playbook: rule 18 changed (name every way a read of a table can differ between sessions, read with ONLY, and list what the structure check does not look at).
- Next run should do first, in this order:
  1. Check Lightspeed access (ENVIRONMENT.md) and record the result.
  2. V2g, test first, the smallest slice yet: R10-1 only (RECORD and the list at the start read `from only public.schema_migrations`; the structure check refuses any pg_inherits row with the table as parent or child; review 10's file as a test read from a second connection; a plain inheritance child inside the file as a second test), plus R10-3 (`reset role` before the post-commit reads) and R10-4 (a try around the two reads) if they fit. Run mutant batches in the background and poll, never in the foreground. New reviewer.
  3. Then V2c (R3-5 with N3 and N4) whatever that review finds below high. Seven migrator rounds have each found a narrower hostile-file route; the header already says a person reviews a file before it is applied. R10-2 goes to V3.

## 2026-12-08, run 13 (seventh hourly run): review 10 findings R10-1, R10-3, R10-4

- Worker: hourly scheduled session `session_01PiasTqZT5kHa5s3rsayCsr`. One builder. Branch `fix/review-10-migrator-record-inheritance`, commit `f6df2de761c173ebd291d62d2c8b57e36a2b9456`.
- Lightspeed access: none. `LS_PERSONAL_TOKEN` not set; the plain request to the store got no HTTP response (curl code 000). Seventh hourly run without access. No parity row could be verified. Nothing in this slice depended on Lightspeed behaviour.
- Baseline before work, commit `2810c45` (develop): `npm ci`, `npm run typecheck` clean, `npm run migrate` 6 applied to an empty database, `node scripts/provision-app-login.mjs`, `npm test` 271 passed, 0 failed (8 files). PostgreSQL 16, Node 22.23.5.
- Branches reviewed: `develop` and the last five fix branches (review 5 to review 9). All merged; no failures or reverts. Open work was review 10's findings (backlog V2g), so nothing new was started.
- Slice (backlog V2g). Tests first: 10 new tests run against the unchanged migrator, 10 failed. Among them: review 10's file gave exit 0; a ghost row in a child made by hand was reported as an applied migration; a session ended after the commit gave a node stack trace ("Unhandled 'error' event", "Connection terminated unexpectedly") and no word about the file, which makes R10-4 a reproduced defect, not an unknown.
  - R10-1: RECORD and the list at the start read `from only public.schema_migrations`. Check 6 counts pg_inherits rows with the table as parent and as child and refuses either ("1 table inherits from it", "it inherits from 1 table"): at every start, before each file, inside the file's transaction, after the commit. Review 10's file is a test, read from a second connection as the owner, and the next run is shown to try the file again.
  - R10-3: `reset role` before the reads after the commit. The next file then also runs as the role the run started as (ASSUMPTIONS.md). A member login that runs as the owner by a connection option stays the owner (tested).
  - R10-4: an error listener on the client; each of the three reads after the commit in its own try; the report says "IS applied" and names each thing that could not be read, and ends with "Inspect the database". Four tests: the session ended while the record is read, ended while the table is checked, and one read failing alone by a lock timeout for the table check and for the PUBLIC read. The tests place the failure with locks: the file takes a share lock and waits on an advisory lock the test holds; the test queues an exclusive lock, which is granted at the migrator's commit.
  - No migration added or changed. No existing test changed (the header comment line only). tests/migrator.db.test.ts went from 69 tests to 83.
  - One of the new tests had a wrong expectation when first written (that the next run's error names the file; an ordinary file failure is reported as the error alone, as before). Corrected before the commit; the migrator was not changed for it.
- Results at the reviewed commit: typecheck clean; 285 tests passed, 0 failed (8 files), measured while four mutant runs shared the cluster. The four lock tests passed 3 times in a row alone and in each of the 25 unmutated or unrelated mutant runs.
- Mutation pass (builder) on scripts/migrate.mjs, each mutant in a copy with tests/migrator.db.test.ts, four at a time, in the background, control passed both times. First batch: 24 eligible, 17 killed, 7 survived (the list at the start without ONLY; the plural of parents; a failure of client.end rethrown; four that drop one of the two "could not be read" flags from the condition or from the "Inspect" clause, which the session-ended tests always set together). Added: a test with two parents, two tests where one read fails alone. Removed: the try around client.end, which never caught anything. Final on the committed code: 23 eligible, 22 killed, 1 survived (the list at the start without ONLY: the structure check refuses any inheritance before the list is read; R11-4). After the pass: 0 `zz_` databases, 0 `zz_` roles.
- Claimed, under review at the time of the commit: that "applied" is only printed when the record is in the table itself and not in a child of it.

## 2026-12-08, review 11 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `aafc7b3fef9b7edd5`, launched by the run 13 session, new to the code, given the commit and the defect entries and not the builder's conclusions, worked in a clone at /tmp/review11 with its own databases and roles (prefix rv11_). Reviewed commit `f6df2de761c173ebd291d62d2c8b57e36a2b9456` against `2810c45`.
- What it reported running, as a non-superuser owner: its own R10-1 file on the commit (exit 1, "IS applied, but its record is NOT in ...", "1 table inherits from it", second connection reads no record) and on the parent (exit 0); its own R10-3 file on both (commit: exit 0, record read by the second connection, next run applies nothing; parent: exit 1 "cannot be read"); the commit's test file against the parent's migrator (14 failed, exactly the new tests); tests/migrator.db.test.ts unmutated once (83 passed, 44 s); the test diff (only the header comment line removed); an em dash scan of the diff (none); 8 of its own mutants; a session ended before the commit and a file that ends its own backend at the commit (exit 1, nothing applied, no hang).
- R10-1 and R10-3: verified fixed. R10-4: verified fixed by the repository's tests only (they fail on the parent; three of its mutants on those lines are killed); it built no reproduction of its own.
- New findings, none a regression from the parent:
  - R11-1 (high): `alter table public.schema_migrations of pg_temp.<composite type>` in a file gives exit 0 "1 applied"; when the migrator's session ends the temporary type is dropped with cascade and takes the record table and every earlier record with it. Check 6 does not look at reloftype.
  - R11-2 (high): check 6 does not look at the columns or their types. (a) checksum changed to a domain in pg_temp: exit 0, the column is gone when the session ends. (b) name changed to an enum with an implicit cast to text through the file's own function, the label renamed by a deferred trigger at the migrator's own `set constraints all immediate`: the read-back finds the record, every other reader sees another name. (b) was not run on the parent.
  - R11-3 (low): a session lost before the commit is reported as the connection error alone, without the first error or the file name; lost during the COMMIT itself is untested.
  - R11-4 (low, test gap): nothing pins the ONLY on the list at the start.
- It found no way for the new error listener to turn a failure into exit 0, and no abuse of `reset role`.
- Reviewer mutants: 8 eligible, 7 killed, 1 survived (the same redundant layer as the builder's).
- Not run by the reviewer: the rest of the suite, typecheck, its own R10-4 reproduction, a session lost during COMMIT, PREPARE TRANSACTION (R9-4), R10-2, partition attach and a temporary table named schema_migrations (by reading only), any superuser-run file.
- The reviewer reported 0 rv11_ databases and 0 roles left; tool time about 6 minutes by the harness.

## 2026-12-08, run 13 close

- Merged `fix/review-10-migrator-record-inheritance` into `develop` (merge `635da87`) after review 11. The merged code is the reviewed commit; only records were added after it. Review 11's findings are NOT fixed in this run, so there is no unreviewed fix in `develop`. Pushed both.
- Correction to this run's claim: the claim as worded holds (a record in a child is not read), but "applied" is still untrue to a later run on the routes of R11-1 and R11-2, where the table or a column is dropped at session end or the name read is not the name stored.
- Open defects after this run: 2 high, 2 medium, 14 low, 2 unknown; no critical. Both high are routes for a hostile migration file run by the owning role; a person reviews a file before it is applied, and neither is new with this run.
- Parity rows changed: none. 0 rows verified against Lightspeed; this run had no Lightspeed access.
- Playbook: rule 18 changed (read the state after the writing process has exited; state the whole of what the table is, not the items found so far).
- Next run should do first, in this order:
  1. Check Lightspeed access (ENVIRONMENT.md) and record the result.
  2. V2h, test first, one slice: R11-1 and R11-2. Write the expected catalog state of public.schema_migrations down once and compare all of it: reloftype = 0; exactly three live columns name, checksum, applied_at with atttypid of pg_catalog text, text, timestamptz (compare oids 25, 25, 1184 or `'pg_catalog.text'::regtype`), no dropped-column surprises needed; no pg_depend row from the table or its columns to an object in a temporary schema. Review 11's three files as tests (finding 1, 2a, 2b in the review 11 entry and in defects.json), each asserting what a second connection reads AFTER the migrator process has exited. Add R11-4 as a comment. Mutant batches in the background. New reviewer.
  3. Then V2c (R3-5 with N3 and N4) unless that review finds a high. This was the eighth migrator round; if review 12 finds another high on the same theme, record it, stop the migrator rounds and move to V2c anyway, since the routes all need a hostile file run by the owner.

## 2026-12-08, run 14 (eighth hourly run): review 11 findings R11-1, R11-2, R11-4

- Worker: hourly scheduled session `session_01PiasTrvjH9oVF1vTYyKvD7`. One builder. Branch `fix/review-11-migrator-record-whole-table`, commit `e05a67c1a2bc1504e654a999a49e2b42268f39af`.
- Lightspeed access: none. `LS_PERSONAL_TOKEN` not set; the plain request to the store got no HTTP response (curl code 000). Eighth hourly run without access. No parity row could be verified. Nothing in this slice depended on Lightspeed behaviour.
- Baseline before work, commit `939ec8a` (develop): `npm ci`, `npm run typecheck` clean, `npm run migrate` 6 applied to an empty database, `node scripts/provision-app-login.mjs`, `npx vitest run` 285 passed, 0 failed (8 files). PostgreSQL 16, Node 22.23.5.
- Branches reviewed: `develop` and the last five fix branches (review 6 to review 10). All merged; no failures or reverts. Open work was review 11's findings (backlog V2h), so nothing new was started.
- Slice (backlog V2h). Tests first: 17 new tests run against the unchanged migrator, 15 failed and 2 passed (the two that describe an honest table). Review 11 did not leave its files in the repository, so all three were written again from its descriptions; each gave exit 0 on the unchanged migrator, 2b included, which review 11 had not run on the parent.
  - R11-1 and R11-2: check 6 now states what the table is. reloftype must be 0. The live columns, in order, must be exactly name, checksum, applied_at with type oids 25, 25, 1184, no type modifier, the default collation (none for the timestamp) and not null. No pg_depend row may lead from the table or a column of it to anything but the schema public (a parent table is already counted by the inheritance check and is not said twice). This is wider than the backlog asked for, which was temporary schemas only (ASSUMPTIONS.md). Checked at the four places check 6 already ran: every start, before each file, inside the file's transaction, after the commit.
  - Messages name a type that is not PostgreSQL's own with its schema (`pg_temp.zz_t`): format_type and pg_describe_object leave the schema out for a temporary type, since the session's temporary schema is always searched for types, and the first version of the message said "of zz_t".
  - R11-4: a comment at the list read at the start, as asked.
  - The table made a typed table of a temporary type at the commit itself cannot be undone. It is reported ("IS applied and recorded, and public.schema_migrations is no longer the plain table") and a test shows the table gone once the migrator has exited.
  - No migration added or changed. No existing test changed (the header comment line only). Two existing tests failed on the first version, because a parent table was reported twice (as a parent and as a dependency); the migrator was changed, not the tests. tests/migrator.db.test.ts went from 83 tests to 101.
- Results at the reviewed commit: typecheck clean; 303 tests passed, 0 failed (8 files).
- Mutation pass (builder) on scripts/migrate.mjs, each mutant in a copy with tests/migrator.db.test.ts, four at a time, in the background, control passed both times: 24 eligible, 22 killed, 2 survived on the first pass. Survivor m17 (dependencies not sorted) was a test whose two dependencies were made in the order they are named in; made in the other order, the mutant is killed (rerun with the control). Survivor m24 (the pg_depend read without classid) stays: it differs only if another catalog holds a row with the table's oid. Final: 24 eligible, 23 killed, 1 survived. The other 22 killed mutants were not run again after that one test was reordered. Two tests were added during the pass (a column taken away; two columns on one type named once). After the pass: 0 `zz_` databases, 0 `zz_` roles.
- Claimed, under review at the time of the commit: that "applied" is only printed when the record table is a table of no type with exactly the columns the migrator made, depending on nothing but its schema.

## 2026-12-08, review 12 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `a90a1479dd68718bc`, launched by the run 14 session, new to the code, given the commit and the review 11 findings and not the builder's conclusions or mutants, worked in a clone at /tmp/review12 with its own databases and roles (prefix rv12_). Reviewed commit `e05a67c1a2bc1504e654a999a49e2b42268f39af` against `939ec8a`.
- What it reported running, as a non-superuser owner on PostgreSQL 16.15, reading from a second connection after the migrator had exited and then running the migrator again: its own files for R11-1, R11-2(a) and R11-2(b) on the commit (each exit 1, rolled back, 6 records intact) and on the parent (each exit 0; table gone, column gone, "applied migration is missing"); tests/migrator.db.test.ts once (101 passed, 44 s); the test diff (only the header comment line removed); an em dash scan (none); 12 of its own mutants; a dump and restore followed by an honest file (applied, then nothing to apply); a database with lc_collate C (6 applied, then 0).
- R11-1, R11-2(a), R11-2(b): verified fixed, ran. R11-4: done, by reading.
- New findings, none a regression from the parent:
  - R12-1 (medium, ran): a file that drops applied_at and adds it again as a stored generated column on a temporary function gets exit 0 "1 applied"; the column is dropped from every record when the session ends. The dependency sits on the pg_attrdef row, which the check does not read, and attgenerated is not compared. No record is lost; the next run refuses to start, which the parent did not notice. Two sentences in the migrator header do not hold for this case.
  - R12-2 (low, ran, disclosed in the header): a default on a temporary function gets exit 0 and the next honest file fails on the not-null constraint.
  - R12-3 (low, test gaps): nothing fails when column names are left out of the comparison, or when the check before each file skips the new parts.
- Tried and not broken, all ran: a primary key index with a temporary collation or another operator class (PostgreSQL refuses), a deferrable primary key (refused as a trigger), R11-1 moved to the commit (reported truthfully), columns dropped and added again in order with a comment, a storage change and an extra index (exit 0 and stable). It found nothing to subvert under the forced search_path, by reading.
- Reviewer mutants: 12 eligible, 10 killed, 2 survived (R12-3).
- Not run by the reviewer: pg_upgrade, any PostgreSQL version other than 16.15, superuser-run files, tablespaces, access methods, extension membership through a trusted extension, partitioning (by reading only), role or database settings that act on later sessions, statistics objects, replica identity, policies with row level security off, the rest of the suite, typecheck.
- The reviewer reported 0 rv12_ databases and 0 roles left; about 11 minutes by the harness.

## 2026-12-08, run 14 close

- Merged `fix/review-11-migrator-record-whole-table` into `develop` (merge `b08efd2`) after review 12. The merged code is the reviewed commit; only records were added after it. Review 12's findings are NOT fixed in this run, so there is no unreviewed fix in `develop`. Pushed both.
- Correction to this run's claim: "depending on nothing but its schema" is true of the table and its columns as pg_depend records them, and not of what belongs to a column (R12-1: a generated expression on a temporary function takes the column with it). The claim in the migrator header is to be corrected with the fix.
- Open defects after this run: 0 high, 3 medium, 15 low, 2 unknown; no critical. The two high findings of review 11 are closed.
- Parity rows changed: none. 0 rows verified against Lightspeed; this run had no Lightspeed access.
- Playbook: rule 13 changed (one mutant for each field a comparison reads).
- Time: tests first, fix, 24 mutants (about 9 minutes), review (about 11 minutes) and records took about 70 minutes.
- Next run should do first, in this order:
  1. Check Lightspeed access (ENVIRONMENT.md) and record the result.
  2. V2c (R3-5 with N3 and N4): the database rules for sales. Review 12 found no high, so the migrator rounds stop here as run 13 decided. This is the first slice since run 6 that is about the product and not the migrator.
  3. R12-1 to R12-3 are in V3, at the front, as one small slice for a later run: attgenerated and attidentity in the column signature, a read of what the table's pg_attrdef rows depend on, review 12's file as a test, the swap test, the header corrected.

## 2026-12-08, run 15 (ninth hourly run): V2c, review 3 finding R3-5 with review 4 findings N3 and N4

- Worker: hourly scheduled session `session_01PiasTpPMbNsGYQ11HYqMqZ`. One builder. Branch `fix/v2c-database-sale-rules`, reviewed commit `52ef73844e28f69a7f5805dcfa9670caa52d000b`, then `257bec2d1e2f214f01651717dac9dbfc532b73c8` (two tests only, after the review).
- Lightspeed access: none. `LS_PERSONAL_TOKEN` not set; the plain request to the store was refused by the workspace egress proxy with HTTP 403 (the host is not on the allowed list). Ninth hourly run without access. No parity row could be verified. Lightspeed's published help pages were read instead for the one question this slice turned on (docs/reference/2026-12-08-inactive-products.md): an inactive product cannot be sold; the pages do not say whether it can be returned or what happens to it on a parked sale.
- Baseline before work, commit `6c95973` (develop): `npm ci`, `npm run typecheck` clean, `npm run migrate` 6 applied to an empty database, `node scripts/provision-app-login.mjs`, `npx vitest run` 303 passed, 0 failed (8 files, 42.7 s). PostgreSQL 16, Node 22.23.5.
- Branches reviewed: `develop` and the last five fix branches (review 7 to review 11). All merged; no failures or reverts. No unreviewed fix was open; review 12's findings were deferred to V3 by run 14, so the top unblocked item was V2c.
- Slice (backlog V2c). Tests first: tests/v2c_sale_rules.db.test.ts, 21 tests against the unchanged schema, 18 failed and 3 passed (the three that describe behaviour that was already right: a retired product can be returned, a refused close writes no event, closeSale ends with one event). Then migration 0007:
  - R3-5: a sale cannot be inserted for inactive staff; a line that is not a return needs an active product; a payment needs an active payment type (new trigger function sale_payment_rules). At close, on a refund every payment is negative, and otherwise a negative payment must be cash, as closeSale's settle does. All refused with 23514, for the owner too.
  - R3-5, audit: a new AFTER trigger (sale_audit_final, runs as the caller, not a definer function) writes sale.closed, sale.returned or sale.voided when a sale leaves SAVED. closeSale no longer writes the event; the detail of a close is the same four figures as before.
  - N3: an open sale and a voided sale refuse any non-zero total.
  - N4, in part: a payment cannot be dated before its sale was opened; a sale cannot close before its opening or its last payment. No date is compared with the database clock: the existing tests and closeSale pass fixed times in, some of them later than the clock at the time of this run, and a rule against the clock would have meant rewriting them. Stated in the migration header and left open.
  - Not decided: closing behind one definer function. It stays an UPDATE by the application login.
  - One existing test was changed, in its fixture and not in what it asserts: "migration 0006 itself is held to it" removed only 0006 from a copy of the migrations and put it back, which cannot work once a later file exists (the migrator refuses a file that sorts before an applied one). It now sets aside 0006 and every later file together. Review 13 was asked whether this weakened the test and said it did not, by reading.
- Results at the reviewed commit `52ef738`: typecheck clean; 324 tests passed, 0 failed (9 files). At `257bec2`: 326 passed, 0 failed.
- Mutation pass (builder) on migration 0007: each mutant a changed copy applied to its own database, then the suite less tests/migrator.db.test.ts (223 tests), one at a time in the background, control passed. 36 eligible, 34 killed, 2 survived: m19 (a sale with due 0 treated as a refund) and m23 (the sale date not compared with created_at). Both were missing tests, not equivalent. Two tests added (commit `257bec2`); control, m19 and m23 rerun: control passed 225, both killed. The other 34 were not run again. After the pass: 0 `zz_` databases, 0 `zz_` roles.
- Claimed, under review at the time of the commit: that the database refuses for every role what closeSale refuses, and that every route to a closed or voided sale writes exactly one audit event.

## 2026-12-08, review 13 (independent): APPROVE WITH FINDINGS

- Reviewer: subagent `aeaf2c616d40084de`, launched by the run 15 session, new to the code, given the commit and the open findings and not the builder's mutants or results, worked in its own clone at /tmp/review13 with its own databases and roles (prefix rv13_). Reviewed commit `52ef73844e28f69a7f5805dcfa9670caa52d000b` against `6c95973`. About 7 minutes by the harness.
- What it reported running: 7 migrations on a clean clone, 223 of 223 tests less the migrator file, then the migrator file 101 of 101; direct SQL as the application login against each claim; 22 mutants of its own; a diff of the restated function bodies against migrations 0005 and 0006.
- R3-5 product, payment type, staff: fixed at insert, partly overall (R13-1), ran. R3-5 signs: fixed, ran (card by the commit's test; store credit and the due 0 case by its own SQL). R3-5 audit: one event for every close or void in the same statement, ran; partly for what the event says (R13-2, R13-3). N3: fixed, ran. N4: partly, and honestly stated, ran.
- Tried and refused, all ran as the application login: delete on sale, line, payment and audit event; update on audit event; calling the two new functions; temporary table shadowing, session_replication_role, disabling the audit trigger; a write at repeatable read; insert as CLOSED or VOIDED; a second void or a close after a void; NULL status, due or paid_at. Two sales closed in one UPDATE gave exactly two events. All 11 functions pin the search_path; only sale_refuse_change_when_final is a definer function; no EXECUTE for PUBLIC on the new ones.
- New findings:
  - R13-1 (medium, ran): the three inactive rules are checked only at insert. A sale opened before the owner deactivated its staff member, its product and its payment type closed afterwards; for inactive staff, lines and payments could still be added.
  - R13-2 (medium, ran): the audit event of a closed sale takes the caller's sale date. created_at -infinity, paid_at 1900, sale_date infinity closed, and the event is dated infinity. A void is dated by the clock, a close is not.
  - R13-3 (medium, ran): the event does not identify the sale: no sale_id, no register_id. Two closes on two registers gave the same event but for the time.
  - R13-4 (low, ran, not new): the application login can insert audit events of its own; with R13-3 a forged one cannot be told from a real one.
  - R13-5 (low, ran, pre-existing): closeSale's range limit is not in the database.
  - R13-6 (low, test gaps): its mutants M9 and M15 survived, the same two rules as the builder's m23 and m19.
- closeSale against the new rules, by reading only: no input found where it now throws a raw database error, other than the deactivation race the migration header discloses.
- Money arithmetic: the restated bodies differ from their predecessors only by the stated additions, by diff.
- The changed migrator test: not weakened, by reading the diff and the passing run; it did not mutate the migrator.
- Reviewer mutants: 22 eligible, 20 killed, 2 survived (R13-6).
- Not checked by the reviewer: concurrent sessions (a payment insert against a close; the deactivation race); closeSale under fuzzed input or concurrency; mutants of the migrator, of record.ts or of the tests; owner-only routes; the wording of defects.json.
- The reviewer reported 0 rv13_ databases and 0 roles left.

## 2026-12-08, run 15 close

- Merged `fix/v2c-database-sale-rules` into `develop` (merge `b7b1020`) after review 13. The merged code is the reviewed commit plus two tests (`257bec2`: tests/v2c_sale_rules.db.test.ts only, written for the two surviving mutants after the review, not seen by a reviewer). No migration, script or source file changed after the review. Review 13's findings R13-1 to R13-5 are NOT fixed in this run, so there is no unreviewed fix in `develop`. Pushed both.
- Correction to this run's claim: "the database refuses what closeSale refuses" holds at the moment each row is inserted and not at close (R13-1); "exactly one audit event" holds for what the trigger writes, and the event does not yet say which sale or a time the caller did not choose (R13-2, R13-3, R13-4). Invariant 12 in CLAUDE.md already says the boundary is not to be called complete; that stands.
- Defects: N3 closed. R3-5 and N4 open in part. Open after this run: 0 high, 6 medium, 16 low, 2 unknown; no critical.
- Parity rows changed: none in status. Rows 3 and 10 carry a note (an inactive product cannot be sold; a retired product can be returned). 0 rows verified against Lightspeed; this run had no Lightspeed access.
- Playbook: rule 12 changed (a rule that reads another row is checked again at close, and tested with a change in between).
- Measured after the merge, `develop`: typecheck clean, 7 migrations on an empty database, 326 tests passed, 0 failed (9 files); npm audit 0 vulnerabilities.
- Time: tests first, migration, 36 mutants (about 8 minutes, in the background during the review), review (about 7 minutes) and records took about 50 minutes.
- Mike sent a two-word message during the run that could not be read ("uae thia"); the session asked what it meant and changed nothing because of it.
- Next run should do first, in this order:
  1. Check Lightspeed access (ENVIRONMENT.md) and record the result.
  2. V2i: review 13 findings R13-1, R13-2, R13-3 as one small slice, test first, a new migration (never edit 0007). R13-1: at close, refuse inactive staff, any line that is not a return with an inactive product, any payment with an inactive type; refuse lines and payments on a sale whose staff member is inactive; each test deactivates between the insert and the close. Decide and record in ASSUMPTIONS.md what a parked sale does here, closest to Lightspeed (its help pages are silent; docs/reference/2026-12-08-inactive-products.md). R13-2: occurred_at of both events from the database clock, the sale date kept in the detail; refuse infinite timestamps. R13-3: sale_id and register_id in both events. Existing tests in tests/v2c_sale_rules.db.test.ts assert the event's date and detail and will need their expected values changed with the rule: say so in the ledger. New reviewer.
  3. Then V3 (R12-1 to R12-3 first).
