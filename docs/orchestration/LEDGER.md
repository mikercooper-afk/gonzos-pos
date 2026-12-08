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
