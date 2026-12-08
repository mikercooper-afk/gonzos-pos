# Learnings

Dated entries, newest at the bottom.

## 2026-12-08

- Reading `/api/2.0` through the signed-in browser works for reference when no token is set. Fetch in the page, write a compact text summary, then read the page text. Returning JSON straight from the script is cut off at about 1,000 characters.
- `npm install` of Vitest 3 reports critical advisories in tinypool; Vitest 4.1.12 is clean. npm 10.9 fails to resolve it without legacy-peer-deps, so `.npmrc` sets it.
- The Lightspeed `products` list never includes `composite_bom`; read each composite by id.

- The first independent review found a high-severity gap (unlimited returns) that 108 passing tests and a 20 of 20 mutation score had missed. Mutation testing only measures the code that exists; it cannot see a rule that was never written. Review by a second agent stays mandatory.
- Connecting tests as the database owner hid the fact that the role switch was not a real boundary. Tests now connect as the application login.
- The local PostgreSQL instance is stopped between turns in this environment. Start it at the top of each run.
- Review 2 showed that rules living only in application code are not rules: the application login could post what the code would refuse. Money rules now live in the database as well, and both are tested.
- A reviewer's own mutation pass found 10 survivors after the builder had reported 20 of 20. The builder's mutants only cover what the builder thought of. Reviewer-chosen mutants are part of every review from now on.
- Review 3 rejected run 5. A SECURITY DEFINER function without pg_temp pinned last in its search_path let the application login run SQL as the owner through a temporary view. Every function now pins its search_path and EXECUTE is revoked from public. Check both on every new function.
- Trigger rules that read other rows are only sound at read committed. The database now refuses other isolation levels for sale writes.
- The builder wrote in the ledger that a boundary was complete before a reviewer had attacked it. Claims about security boundaries are written as claims under review until a reviewer has tried to break them.
- Three review rounds each found something the previous fix introduced or missed. Fixing review findings is new code and gets its own review, every time.
- `alter default privileges in schema X revoke ...` cannot take away a built-in default; it stored nothing and nothing said so. Only the form without a schema changes the default, and it is stored per database and per creating role (`pg_default_acl`). After any privilege statement, read the catalog back in a test.
- Default privileges and database ACLs are settings of one database, not of the cluster. The builder assumed cluster-wide and briefed a reviewer that way; the reviewer checked `pg_class.relisshared` and corrected it. State where a setting lives only after reading it from the catalog.
- First hourly run: the reviewer subagents took about 15 and 12 minutes each. One review of the last fix plus one small fix slice plus its review fills the hour. Keep fix slices to what one review found.
- The hourly workspace had no route to the Lightspeed store (network refusal, no token). Parity verification cannot happen from these runs until that changes.
- A test that shows a statement is blocked by waiting a fixed time is only sound if its final assertion fails when the lock is absent. Review 5 ran both such tests 50 times, 25 under load, with no failure.
- Run 8: the migrator check for F2 tested ownership of public.sale because migration 0006 tested the same thing. Review 6 transferred ownership and got a PUBLIC-executable function through the migrator: `reassign owned` and `alter table ... owner to` do not move a role's pg_default_acl entry. Copying an earlier check copies its blind spot; ask what the check is a stand-in for.
- Run 8: MIGRATIONS_DIR made database mutants cheap: a mutated copy of db/migrations applied to a fresh database, then the whole suite. 9 database mutants plus the control ran in about a minute.
- Run 8: a test that creates a superuser login is itself a risk in any cluster that outlives the test. Review 6 killed the run hard and the login stayed behind. Test fixtures get the least privilege that still proves the point.
- Run 8: one fix slice, its mutation pass and one review (about 10 minutes for the reviewer) took roughly 40 minutes. The reviewer ran `pkill` on a pattern that matches any vitest worker; brief reviewers to kill only their own process ids.
- Run 8: the plain request to the Lightspeed store returned no HTTP response at all (curl code 000) and no token was set. Second hourly run without access.
