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
