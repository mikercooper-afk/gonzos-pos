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
