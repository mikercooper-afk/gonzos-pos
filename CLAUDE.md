# CLAUDE.md: gonzos-pos

Point of sale for Gonzo's Pool Bar, built to exact functional parity with what Gonzo's does in Lightspeed Retail (X-Series). Our own screens, never Lightspeed's code, branding or designs.

## Session start

1. Read this file.
2. Read ORCHESTRATION_PROMPT.md and operate under it.
3. Read docs/orchestration/ (PLAYBOOK, BACKLOG, LEDGER, LEARNINGS, ASSUMPTIONS) and docs/parity/PARITY.md.

## Stack

TypeScript, native self-hosted PostgreSQL through server-only parameterized `pg`, versioned SQL migrations in db/migrations, Vitest. Next.js arrives with the first screen slice. Supabase is prohibited everywhere.

## Run

Two database logins. The owner (`MIGRATION_DATABASE_URL`) runs migrations. The application (`DATABASE_URL`) is a separate login that is a member of `app_role`, is not a superuser and owns nothing, so grants and triggers are a real boundary. Tests use both.

```
npm ci
npm run typecheck
npm run migrate                        # needs MIGRATION_DATABASE_URL
node scripts/provision-app-login.mjs   # needs MIGRATION_DATABASE_URL, APP_DB_USER, APP_DB_PASSWORD
npm test                               # needs DATABASE_URL and MIGRATION_DATABASE_URL
```

## Invariants

1. All money is integers. What a customer pays and every tender is in cents. Ex-VAT prices and tax are in E5 (0.00001 rand), as Lightspeed holds them; quantities are in thousandths. bigint in the database. No float or numeric money.
2. venue_id on every table.
3. audit_event is append-only: no update, delete or truncate, for any role.
4. UTC storage, SAST display.
5. Business rows and their audit event are written in one transaction. A refusal writes nothing.
6. Card payments are a manual amount entry. No card data, no payment integration.
7. Lightspeed is read-only. Never write to it. Never commit or print its token.
8. An applied migration is never edited. Add a new one.
9. A closed sale, its lines and its payments never change, for any role. A sale can only close when its totals, payments and invoice number agree with what is stored.
10. A return is tied to its original sale: negative lines only, products on the original, never more than was sold less earlier returns, at the original price.
11. venue_id agrees between a row and everything it points at (composite foreign keys).
12. The database enforces the sale rules itself: line arithmetic, product price and tax, return limits, totals, payments and the invoice number. The application login has only the grants that closing a sale needs. Known gaps are listed in docs/quality/defects.json (R3-5): do not describe this boundary as complete until a reviewer has verified it.
13. The tax rate is fixed on the line at the time of sale.
14. Every database function has `set search_path = pg_catalog, public, pg_temp` and names tables with the schema. EXECUTE is never left with PUBLIC. The application login cannot create temporary objects.
15. Sale, line and payment writes happen at read committed isolation only; the database refuses any other level.

## Human gates

Merges to main, deploys, spending, signups, credentials, real customer data.

## Style

No em dashes anywhere.
