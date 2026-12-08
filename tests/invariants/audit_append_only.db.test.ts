import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closePool, withTransaction } from "../../src/lib/db";
import { closeOwnerPool, ownerPool } from "../helpers/owner";
import { appendAudit } from "../../src/modules/audit/audit";

let venueId: string;
const at = new Date("2026-12-08T06:00:00Z");

beforeAll(async () => {
  const res = await ownerPool().query<{ venue_id: string }>("insert into venue (name) values ($1) returning venue_id", [`Audit test ${Date.now()}`]);
  venueId = res.rows[0]!.venue_id;
});
afterAll(async () => { await closePool(); await closeOwnerPool(); });

async function count(): Promise<number> {
  const res = await ownerPool().query<{ n: string }>("select count(*) as n from audit_event where venue_id = $1", [venueId]);
  return Number(res.rows[0]!.n);
}

describe("audit_event is append-only", () => {
  test("the app role can append and the row is stored as given", async () => {
    const id = await withTransaction((c) => appendAudit(c, { venueId, actorId: null, action: "test.append", detail: { lines: 2, total_cents: 1250 }, occurredAt: at }));
    const res = await ownerPool().query("select action, detail, occurred_at from audit_event where audit_event_id = $1", [id]);
    expect(res.rows[0]).toEqual({ action: "test.append", detail: { lines: 2, total_cents: 1250 }, occurred_at: at });
  });

  test.each([
    ["update", "update audit_event set action = 'changed' where venue_id = $1"],
    ["delete", "delete from audit_event where venue_id = $1"],
  ])("the app role cannot %s", async (_name, sql) => {
    const before = await count();
    await expect(withTransaction((c) => c.query(sql, [venueId]))).rejects.toMatchObject({ code: "42501" });
    expect(await count()).toBe(before);
  });

  test.each([
    ["update", "update audit_event set action = 'changed' where venue_id = $1", [0]],
    ["delete", "delete from audit_event where venue_id = $1", [0]],
  ])("even the owner cannot %s: the trigger refuses", async (_name, sql) => {
    const before = await count();
    expect(before).toBeGreaterThan(0);
    await expect(ownerPool().query(sql, [venueId])).rejects.toThrow(/append-only/);
    expect(await count()).toBe(before);
  });

  test("truncate is refused", async () => {
    await expect(ownerPool().query("truncate audit_event")).rejects.toThrow(/append-only/);
  });

  test("a failed transaction leaves no audit row behind", async () => {
    const before = await count();
    await expect(withTransaction(async (c) => {
      await appendAudit(c, { venueId, actorId: null, action: "test.rollback", detail: {}, occurredAt: at });
      throw new Error("refused");
    })).rejects.toThrow("refused");
    expect(await count()).toBe(before);
  });
});
