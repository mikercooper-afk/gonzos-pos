# CLAUDE.md: gonzos-pos

Point of sale for Gonzo's Pool Bar, built to exact functional parity with what Gonzo's does in Lightspeed Retail (X-Series). Our own screens, never Lightspeed's code, branding or designs.

## Session start

1. Read this file.
2. Read ORCHESTRATION_PROMPT.md and operate under it.
3. Read docs/orchestration/ (PLAYBOOK, BACKLOG, LEDGER, LEARNINGS, ASSUMPTIONS) and docs/parity/PARITY.md.

## Stack

TypeScript, native self-hosted PostgreSQL through server-only parameterized `pg`, versioned SQL migrations in db/migrations, Vitest. Next.js arrives with the first screen slice. Supabase is prohibited everywhere.

## Run

```
npm ci
npm run typecheck
DATABASE_URL=<disposable loopback url> npm run migrate
DATABASE_URL=<same> npm test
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

## Human gates

Merges to main, deploys, spending, signups, credentials, real customer data.

## Style

No em dashes anywhere.
