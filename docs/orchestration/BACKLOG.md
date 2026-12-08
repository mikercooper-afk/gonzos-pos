# Backlog

Highest priority first. One item per run. Tick an item only when its branch has passing tests and an independent review recorded in LEDGER.md.

## Open review findings (do these before anything else)

- [ ] V1. Independent review of migration 0005 and run 6, repeating review 3's attacks as the application login.
- [ ] V2. R3-5: database rules for inactive product, payment type and staff, and payment signs; decide whether closing moves behind one definer function.
- [ ] V3. R3-7: lock order on an open sale. R3-8: tax rate backfill check. R3-11: overflow as a fault.
- [ ] V4. R3-9: tests for the ten surviving reviewer mutants.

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
