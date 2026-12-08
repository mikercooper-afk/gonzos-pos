# Assumptions

Choices made without asking Mike. Newest at the bottom. Each has a date, the choice, the reason and the Lightspeed evidence.

| Date | Choice | Reason and evidence |
|---|---|---|
| 2026-12-07 | Target is Lightspeed Retail (X-Series), store gonzosbar | Base URL in docs/reference/lightspeed-api.md |
| 2026-12-07 | Sales can stay open as tabs before payment | Sales carry created_at (tab opened) and sale_date (paid), up to 8 hours apart |
| 2026-12-07 | Specials are promotions on existing products, never new products | Mike's standing rule for Lightspeed |
| 2026-12-07 | Draught beer is one stock product in litres; serving sizes are composites that deduct litres | Mike's standing rule for Lightspeed |
| 2026-12-07 | VAT is 15 percent standard rate | Confirmed 2026-12-08: default tax "Standard Tax Rate" is 0.15 |
| 2026-12-08 | Prices are stored excluding VAT and tax is computed per line | Live survey: price_excluding_tax populated, price_including_tax null |
| 2026-12-08 | The Lightspeed tax "Standard Rate" with rate -0.15 is not reproduced | Negative rate looks like a setup error; logged as differs when the taxes row is built |
| 2026-12-08 | Next.js is added with the first screen slice, not in the scaffold | Keeps the foundation small and fast to test |
| 2026-12-08 | Vitest pinned to 4.1.12 with legacy-peer-deps | Earlier versions carry open advisories; npm 10.9 fails to resolve the tree otherwise |
| 2026-12-08 | Ex-VAT prices and tax are held as integers in units of 0.00001 rand (E5); quantities in thousandths; only the amount due and tenders are in cents | Lightspeed holds five decimals on unit price and tax; see docs/reference/2026-12-08-sale-arithmetic.md |
| 2026-12-08 | Rounding is half away from zero at every step | No tie observed in Lightspeed; to be tested in P2 |
| 2026-12-08 | Line tax is line price x rate at five decimals (the tax_components figure) | 320 of 320 lines agree; one fractional line differs by a third of a cent on the other field |
| 2026-12-08 | Change and cash back are recorded as a negative Cash payment | Seen on multi-payment sales |
| 2026-12-08 | A negative line is only allowed on a return that names its original sale | All 3 negative lines seen in Lightspeed had return_for set |
| 2026-12-08 | A return refunds at the original line's price and discount, not today's price | Lightspeed return lines carried the original unit price with price_set true |
| 2026-12-08 | A return cannot exceed the original quantity less earlier returns, and a return cannot itself be returned | Control rule; Lightspeed's own limit to be confirmed in S6a |
| 2026-12-08 | Each return rounds to cents on its own; cumulative refunds are not forced to equal the original payment | Lightspeed records and pays each return sale rounded on its own |
| 2026-12-08 | A sale can be voided only while it has no payments | Lightspeed voided sales carried no lines or payments |
| 2026-12-08 | A line's unit price plus discount must equal the product's price; manual price overrides are not allowed yet | Lightspeed has a price_set flag; override rules arrive with their own slice |
| 2026-12-08 | The migrator's PUBLIC check leaves out temporary functions of other live sessions and counts those of its own session | R7-5. Measured in run 10: another login cannot call a function in another session's temporary schema (permission denied for the schema), and it ends with that session. Not a Lightspeed question |
| 2026-12-08 | No extension is allowed for: an extension whose functions PUBLIC may execute stops every migration until they are revoked | R7-5. No extension is in use. An allow list is added, with review, in the slice that first needs an extension |
| 2026-12-08 | The migrator refuses a file unless the migrating role owns public.schema_migrations, and refuses row level security on it even when not forced | R9-1. Review 9 named the expected owner as part of the check; an owner other than the migrating role can hide rows later without any file. Consequence recorded in ENVIRONMENT.md: an ownership transfer must include this table. Not a Lightspeed question |
| 2026-12-08 | After a file's commit the migrator runs `reset role`, so the reads after the commit and the next file run as the role the run started as, whatever role the file left | R10-3. The reads are about what the next run will find, and the next run starts as that role. A file that needs another role for one statement can still set it for itself; it does not carry over to the next file |
| 2026-12-08 | The migrator refuses any dependency of public.schema_migrations or its columns other than on the schema public, permanent or temporary, and refuses columns that differ from the ones it makes in any of name, order, type, type modifier, collation or not null | R11-1, R11-2. The backlog asked for temporary schemas only. A permanent type, domain or extension the table hangs on can be dropped with cascade later and take the records or a column with it, and review 11 asked for the whole of what the table is. Consequence: nobody may add a column to this table. Not a Lightspeed question |
| 2026-12-08 | An inactive product cannot be put on a sale line, and a product made inactive after it was sold can still be returned | Lightspeed help: inactive products "are disabled from being sold"; a deleted product "can still be processed as part of a return"; nothing is said about returning an inactive one, and closeSale already allowed it. docs/reference/2026-12-08-inactive-products.md. Not observed live |
| 2026-12-08 | Inactive staff cannot open a sale and an inactive payment type cannot take a payment, positive or negative, a refund included | closeSale already refused both; the database now refuses the same. Lightspeed's rule for refunding to a retired payment type is not known; to be checked with access |
| 2026-12-08 | A sale with nothing due is settled as a sale, not as a refund: positive tenders, and a negative payment only as cash | As closeSale's settle does. Only a negative amount due makes every payment negative |
| 2026-12-08 | A negative payment on a sale must be of a cash payment type | Change and cash back are a negative Cash payment in Lightspeed (earlier assumption); closeSale writes change to the cash type only |
| 2026-12-08 | An open or voided sale stores zero totals; totals are written only at close | Review 4 N3. Lightspeed's voided sales came back with no lines and no payments. Parked sales (S7) will need totals on a SAVED sale, as Lightspeed shows them; the rule changes in that slice |
| 2026-12-08 | The database writes the audit event of a closed or voided sale; closeSale no longer does. A void is dated by the database clock, a close by its sale date | R3-5: a direct post left no event. Review 13 found the close date is the caller's (R13-2); to be changed in V2i. Not a Lightspeed question |
| 2026-12-08 | Dates are only held in order (opening, payments, sale date); none is compared with the database clock yet | N4 in part. The tests and closeSale pass the time in, and a replay of a Lightspeed day (P2) needs past dates; which writes take the clock is decided in V2i with R13-2 |
