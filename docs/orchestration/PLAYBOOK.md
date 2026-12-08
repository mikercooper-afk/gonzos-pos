# Playbook

How each run works. Every run changes one rule here and cites its evidence. Remove rules that did not help.

1. Test first. Write the failing test, then the code.
2. One small slice per run. A slice goes through storage, logic, permission check, screen where relevant, audit and tests.
3. Money is integer cents. Any amount that does not parse is refused, never defaulted.
4. A refusal writes nothing. Business rows and the audit event are written in one transaction.
5. What the app must never do is refused by the database, not only by code.
6. Research before a major component. Save dated sources in docs/research/.
7. The builder never reviews its own work.
8. Record what was measured, with the command and the commit. Unknown stays unknown.
9. Plain default screens. Function and correctness before visual refinement.
10. For every money movement, write down the abuse cases first (too much, twice, wrong owner, wrong sign, wrong venue) and test each one.
11. Tests connect as the application login. The owner connection is for seeding and for proving that triggers bind the owner too.

## Change log

| Date | Rule | Change | Evidence |
|---|---|---|---|
| 2026-12-08 | 10 | Added | Review 1 finding 1: unlimited returns passed 108 tests |
| 2026-12-08 | 11 | Added | Review 1 finding 7: owner connection hid a missing privilege boundary |
