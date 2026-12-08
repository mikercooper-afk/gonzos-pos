# Backlog

Highest priority first. One item per run. Tick an item only when its branch has passing tests and an independent review recorded in LEDGER.md.

## Open review findings (do these before anything else)

- [x] V1. Independent review of migration 0005 and run 6. Done: review 4 (APPROVE WITH FINDINGS); its N1, N6, N7 fixed in run 7 and checked by review 5.
- [x] V2a. Review 5 findings F4 and F6, and the F2 migrator check. Done in run 8, checked by review 6 (APPROVE WITH FINDINGS): F4 and F6 verified fixed, F2 only partly (R6-1).
- [x] V2b. Review 6 findings R6-1, R6-2, R6-3, R6-4, R6-6. Done in run 9, checked by review 7 (APPROVE WITH FINDINGS): all five verified; the outcome check is not complete (R7-1 to R7-4).
- [ ] V2d. Review 7 findings, first, test first: R7-1 (a file that contains COMMIT: require the migrator's own transaction is still open after the file, say truthfully what happened), R7-2 (set constraints all immediate before the outcome check; check again after COMMIT and at every start, including the no-op path), R7-3 (pg_catalog-only search_path and operator(pg_catalog.=) for the check queries), R7-4 (exclude system functions by oid, not schema name), R7-5 (decide and document extensions and other sessions' temporary functions), R7-6 (tests for a procedure and an aggregate, and that the default check repeats before every file), R7-7 (child timeout below the test timeout, temp file in the cleanup list, independent tests). Correct the migrator header: it must not say the outcome check is the whole outcome until a reviewer has failed to break it. New reviewer.
- [ ] V2c. R3-5 with N3 and N4: database rules for inactive product, payment type and staff, payment signs, totals on open and voided sales, and dates; decide whether closing moves behind one definer function.
- [ ] V3. R3-7: lock order on an open sale. R3-8: tax rate backfill check. R3-11: overflow as a fault. N5: advisory lock stalls. N2: re-assert the temporary-object revoke when the migrator runs. R6-5: schema-qualify the migrator's own table and pin its search_path.
- [ ] V4. R3-9: the eight review 3 mutants not yet re-run. F3: a stronger check of schema names than the regex.
- [ ] V5. Lightspeed access for hourly runs: runs 7, 8 and 9 had none (no token, host not reachable from the workspace network). Until it works, no parity row can be verified. Needs Mike to allow the host or set the token in the environment; do not ask, keep building and mark rows built.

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
