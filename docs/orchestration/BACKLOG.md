# Backlog

Highest priority first. One item per run. Tick an item only when its branch has passing tests and an independent review recorded in LEDGER.md.

## Open review findings (do these before anything else)

- [x] V1. Independent review of migration 0005 and run 6. Done: review 4 (APPROVE WITH FINDINGS); its N1, N6, N7 fixed in run 7 and checked by review 5.
- [x] V2a. Review 5 findings F4 and F6, and the F2 migrator check. Done in run 8, checked by review 6 (APPROVE WITH FINDINGS): F4 and F6 verified fixed, F2 only partly (R6-1).
- [x] V2b. Review 6 findings R6-1, R6-2, R6-3, R6-4, R6-6. Done in run 9, checked by review 7 (APPROVE WITH FINDINGS): all five verified; the outcome check is not complete (R7-1 to R7-4).
- [x] V2d. Review 7 findings R7-1 to R7-7. Done in run 10, checked by review 8 (APPROVE WITH FINDINGS): all seven verified; five low findings follow (R8-1 to R8-5) and one from the run itself (R8-6).
- [x] V2e. Review 8 findings R8-1 to R8-4 and R8-6, and the two paired-mutant tests. Done in run 11, checked by review 9 (APPROVE WITH FINDINGS): all verified; one medium and two low findings follow (R9-1 to R9-3) and one unknown (R9-4).
- [x] V2f. Done in run 12, checked by review 10 (APPROVE WITH FINDINGS): R9-1 to R9-3 verified; one medium follows (R10-1). Was: Review 9 findings, first, test first, small: R9-1 (medium: check the structure of public.schema_migrations under the forced search_path, in the file's transaction and after the commit: ordinary table, expected owner, no row level security, no rules, no user triggers, the primary key; both of review 9's files as tests), R9-2 (after the commit, tell a missing record from one with another checksum), R9-3 (state the transaction id comparison as defence in depth). New reviewer. If that review finds only low findings, record them and go to V2c without another migrator round.
- [x] V2g. Done in run 13, checked by review 11 (APPROVE WITH FINDINGS): R10-1, R10-3 and R10-4 verified; two high findings follow (R11-1, R11-2), neither a regression.
- [x] V2h. Done in run 14, checked by review 12 (APPROVE WITH FINDINGS): R11-1, R11-2 and R11-4 verified; one medium and two low follow (R12-1 to R12-3), no high, so the migrator rounds stop and V2c is next. Was: Review 11 findings R11-1 and R11-2 (both high), test first, one slice: the structure check requires reloftype = 0, exactly the columns name, checksum, applied_at with the pg_catalog type oids of text, text, timestamptz, and no pg_depend row from the table or its columns to anything in a temporary schema. Review 11's three files as tests, each with the table read from a second connection AFTER the migrator has exited. R11-4 with it (one comment). New reviewer. After that review go to V2c unless it finds a high.
- [x] V2c. Done in run 15 (migration 0007), checked by review 13 (APPROVE WITH FINDINGS): N3 verified fixed; R3-5 and N4 fixed in part; three medium and three low follow (R13-1 to R13-6), no high. Closing stays an UPDATE by the application login; the question of a definer function moves to V2i with R13-4.
- [ ] V2i. Review 13 findings, first, test first, one small slice, new reviewer: R13-1 (medium: check staff, every line's product and every payment's type again at close; staff also at line and payment insert; a test with a deactivation between insert and close), R13-2 (medium: date both audit events by the database clock and keep the sale date in the detail; refuse infinite timestamps on sale and payment), R13-3 (medium: sale_id and register_id in both audit events). R13-4 and R13-5 only if the slice stays small.
- [ ] V3. First, as one small slice: R12-1 (medium: attgenerated and attidentity in the column signature, and no pg_depend row from the table's pg_attrdef entries to anything but their own column; review 12's file as a test read after the migrator has exited; correct the two header sentences), R12-2 with it, R12-3 (the name and checksum swap as a test; a comment for the check before each file). Then: R3-7: lock order on an open sale. R3-8: tax rate backfill check. R3-11: overflow as a fault. N5: advisory lock stalls. N2: re-assert the temporary-object revoke when the migrator runs. R6-5: pin the session search_path for migration files (the table is qualified since run 10). R8-5: the no-op needs CREATE on the schema. R9-4: PREPARE TRANSACTION in a file, on a cluster that allows it. R10-2: compare the earlier records after the commit with the list read at the start. R11-3: a session lost before or during the commit.
- [ ] V4. R3-9: the eight review 3 mutants not yet re-run. F3: a stronger check of schema names than the regex.
- [ ] V5. Lightspeed access for hourly runs: runs 7 to 15 had none (no token; in run 11 the workspace egress proxy answered 403 for the store host, so the host is not on the allowed list). Until it works, no parity row can be verified. Needs Mike to allow the host or set the token in the environment; do not ask, keep building and mark rows built.

## Foundations

- [ ] F0. Survey Lightspeed (API, browser or published docs) and complete docs/parity/PARITY.md with every function Gonzo's uses.
- [ ] F1. Scaffold: Next.js, TypeScript, Vitest, native pg pool, versioned SQL migration runner, CI on a disposable PostgreSQL service. No Supabase.
- [ ] F2. Core schema: venue, user, role. venue_id on every table. Integer cents. Append-only audit event table with no update or delete grant.
- [ ] F3. Staff login and roles (cashier, manager). Role checks enforced by the database as well as the code.

## Selling

- [ ] S1. Products and categories, with price in cents and effective-dated price changes.
- [ ] S2. Promotions on existing products: happy hour window and weekday specials, read from Lightspeed promotions.
- [ ] S2a. Composite products with a bill of materials (draught beer litres, combos).
- [ ] S2b. Taxes and price books as in Lightspeed.
- [ ] S3. Sale: open as a tab, add lines, discounts, total, close. Idempotent submission.
- [ ] S4. Tenders: cash and manual card entry, split tender, change due. Card is an amount only.
- [ ] S5. Receipt and reprint from the original sale, no second posting.
- [ ] S6. Void and refund with manager authorisation and audit.
- [ ] S6a. A return may not exceed what was sold on the original sale, net of earlier returns. Check Lightspeed's rule first.
- [ ] S7. Parked sales: save, retrieve, add and void lines, then close.

## Cash control

- [ ] C1. Till session: opening float, cash movements with reasons, payouts.
- [ ] C2. Blind close: count first, then show expected and variance, manager sign-off.
- [ ] C3. Main float and daily card total for reconciliation against the terminal settlement.

## Stock

- [ ] K0. Suppliers, purchase orders and receiving against them.
- [ ] K1. Stock on hand with average cost, adjustments with reasons.
- [ ] K2. Sale reduces stock in the same transaction.
- [ ] K3. Daily stock count and variance.

## Reporting

- [ ] R1. Daily closure report.
- [ ] R2. Monthly sales by product and category.
- [ ] R3. Stock valuation at month end.

## Quality programme

- [ ] Q1. Independent reference calculator for sale totals, tenders and change.
- [ ] Q2. Mutation runner for money and stock logic.
- [ ] Q3. Security review of login, roles and input handling.

## Parity

- [ ] P1. Import the Lightspeed product catalogue, taxes, payment types and promotions as seed data, read-only.
- [ ] P2. Replay a day of Lightspeed sales through the POS and compare totals, tax, tenders and stock movement to the cent.
- [ ] P3. Compare a register closure and a stock count against Lightspeed.
