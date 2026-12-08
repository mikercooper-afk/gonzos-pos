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
12. Every money rule is enforced twice: in the coordinator, and in the database by constraint or trigger. Test the database rule by direct insert. A database rule that reads another row (active, a price, a rate) is written down with the moment it is checked; if the row it reads can change while the sale stays open, the rule is checked again at close, and its test changes that row between the insert and the close.
13. The reviewer runs its own mutants. The builder's mutation score alone is not evidence. When a check compares several fields at once (a signature, a row, a list of flags), the builder runs one mutant for each field that leaves that field alone out of the comparison, and each needs a test that changes only that field; and a test about order builds its input in an order that is not the expected one.
14. Every new database function: fixed search_path with pg_temp last, schema-qualified table names, EXECUTE revoked from public, and for a definer function a check of the table it runs on. Add a revert check for each.
15. A security claim goes in the ledger as 'claimed, under review' until an independent reviewer has attacked it as the application login.
16. After any grant, revoke or default privilege statement, a test reads the result back from the catalog (pg_default_acl, proacl, has_*_privilege) and tries the forbidden thing with a new object. A privilege statement that runs without error proves nothing.
17. A guard checks the property that matters, not a stand-in for it. Where the outcome can be read back after the action (no function executable by PUBLIC, no row changed), assert the outcome inside the same transaction as well as the precondition. Then ask what can still run after the check or end the transaction before it (a COMMIT in the checked input, deferred triggers), and run the guard's own queries under a forced pg_catalog search_path with qualified operators.
18. When a guard reports what happened (applied, not applied, recorded, rolled back), each of those words is a claim: read it back from the database before printing it, on the error path as well as the normal one, and test the message against the state. A read-back made by the session that wrote is evidence only for that session: when the claim is about what a later run or another role will find, first check that the thing read is the plain table it is taken for (no row level security, no view, rule or trigger in its place), and have the test read the state from a second connection as the role the claim is about. A list of what the table must be is not enough by itself: ask what the exact SELECT reads and how that can differ between sessions (inheritance children, temporary objects, row level security, views), close it in the query where possible (FROM ONLY, schema-qualified names), and write in the code what the check does not look at. When the claim is about what a later run finds, the test reads the state after the writing process has exited, not only from a second connection while it lives (things that depend on a temporary object go when the session ends), and the check states the whole of what the table is (its type, its columns and their types, what it depends on), not the items found so far.
11. Tests connect as the application login. The owner connection is for seeding and for proving that triggers bind the owner too.

## Change log

| Date | Rule | Change | Evidence |
|---|---|---|---|
| 2026-12-08 | 10 | Added | Review 1 finding 1: unlimited returns passed 108 tests |
| 2026-12-08 | 11 | Added | Review 1 finding 7: owner connection hid a missing privilege boundary |
| 2026-12-08 | 12 | Added | Review 2 finding 5: direct inserts posted invented lines |
| 2026-12-08 | 13 | Added | Review 2: 10 of 25 reviewer mutants survived after the builder reported 20 of 20 |
| 2026-12-08 | 14 | Added | Review 3 findings 1, 2 and 4: temporary-object shadowing and a public definer function |
| 2026-12-08 | 15 | Added | Review 3: run 5 recorded a boundary as complete that a reviewer then broke |
| 2026-12-08 | 16 | Added | Review 4 finding N1: a revoke in migration 0005 ran cleanly, stored nothing, and 174 tests passed |
| 2026-12-08 | 17 | Added | Review 6 finding 1: the migrator checked who owns public.sale; after `reassign owned` the new owner passed the check and created a function PUBLIC could execute |
| 2026-12-08 | 17 | Changed | Review 7 findings 1 to 3: the in-transaction outcome check of run 9 was passed by a file containing COMMIT, by a deferred constraint trigger granting at commit, and by a hostile `=` operator on the search_path |
| 2026-12-08 | 18 | Added | Review 8 findings 1 to 3: "1 applied" with no record row (a rule on schema_migrations), "NOT recorded" with the row present, and a commit followed by an error reported only as the error |
| 2026-12-08 | 18 | Changed | Review 9 finding 1: the run 11 read-back passed and the migrator printed "1 applied" while row level security tied to the backend pid, or a view in place of the table, hid the record from every other session; the next run tried to apply the file again |
| 2026-12-08 | 18 | Changed | Review 10 finding 1: the run 12 structure check listed kind, owner, row level security, rules, triggers and key, and the migrator still printed "1 applied" while the record sat in a temporary inheritance child that only its own session reads |
| 2026-12-08 | 13 | Changed | Run 14 and review 12: the builder ran a mutant for four of the five compared column fields and the reviewer's mutant on the fifth (the column name) survived; two more builder mutants survived only because the test's input was already in the expected order |
| 2026-12-08 | 18 | Changed | Review 11 findings 1 and 2: the run 13 check passed and the migrator printed "1 applied" while the record table, or its checksum column, hung on a temporary type and was dropped when the migrator's session ended; and while a column of another type let the read-back find a name no other reader sees |
| 2026-12-08 | 12 | Changed | Review 13 finding R13-1: run 15 refused inactive staff, product and payment type at insert only; the reviewer opened a sale, had the owner deactivate all three, and closed it. 34 of 36 builder mutants were killed and none of them could see it, because every test inserted and closed in one breath |
