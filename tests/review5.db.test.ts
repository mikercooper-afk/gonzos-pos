// Review 5 (8 December 2026), finding F4: the seven reviewer mutants of
// migration 0006 that no test killed. The owner connection is used where the
// application login would be stopped by a missing grant before the trigger is
// reached: the point of each test is the trigger.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closePool, getPool } from "../src/lib/db";
import { closeOwnerPool, ownerPool } from "./helpers/owner";
import { closeSale } from "../src/modules/sale/record";
import { seedVenue, type Seed } from "./helpers/seed";

let s: Seed;
const now = new Date("2026-12-08T19:30:00Z");
beforeAll(async () => { s = await seedVenue(); });
afterAll(async () => { await closePool(); await closeOwnerPool(); });

const app = () => getPool();
const owner = () => ownerPool();
const openSale = async (): Promise<string> =>
  (await app().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, request_hash, status, created_at) values ($1, $2, $3, $4, 'x', 'SAVED', now()) returning sale_id",
    [s.venueId, s.registerId, s.staffId, randomUUID()])).rows[0].sale_id;
const insertSale = (columns: string, values: string) =>
  owner().query(`insert into sale (venue_id, register_id, staff_user_id, idempotency_key, request_hash, created_at, ${columns}) values ($1, $2, $3, $4, 'x', now(), ${values})`,
    [s.venueId, s.registerId, s.staffId, randomUUID()]);
const r5Line = "insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, $3, $4, $5, 15000, 1000, 435000, 435000, 65250) returning sale_line_id";
const count = async (table: "sale_line" | "sale_payment", saleId: string): Promise<number> =>
  (await owner().query(`select count(*)::int as n from ${table} where sale_id = $1`, [saleId])).rows[0].n;

describe("a sale can only be inserted as SAVED, with nothing decided yet (owner connection)", () => {
  test("control: the owner can insert a plain SAVED sale", async () => {
    const before = (await owner().query("select count(*)::int as n from sale where venue_id = $1", [s.venueId])).rows[0].n;
    await insertSale("status", "'SAVED'");
    const after = (await owner().query("select count(*)::int as n from sale where venue_id = $1", [s.venueId])).rows[0].n;
    expect(after).toBe(before + 1);
  });

  test.each([
    ["as VOIDED", "status", "'VOIDED'"],
    ["as CLOSED", "status", "'CLOSED'"],
    ["with an invoice number", "status, invoice_number", "'SAVED', 7"],
    ["with a sale date", "status, sale_date", "'SAVED', now()"],
  ])("a sale inserted %s is refused by the trigger and stores nothing", async (_label, columns, values) => {
    const before = (await owner().query("select count(*)::int as n from sale where venue_id = $1", [s.venueId])).rows[0].n;
    await expect(insertSale(columns, values)).rejects.toMatchObject({ code: "42501", message: expect.stringMatching(/must be inserted as SAVED with no totals/) });
    const after = (await owner().query("select count(*)::int as n from sale where venue_id = $1", [s.venueId])).rows[0].n;
    expect(after).toBe(before);
  });

  test("the application login cannot insert a sale as VOIDED either", async () => {
    await expect(app().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, request_hash, status, created_at) values ($1, $2, $3, $4, 'x', 'VOIDED', now())",
      [s.venueId, s.registerId, s.staffId, randomUUID()])).rejects.toMatchObject({ code: "42501", message: expect.stringMatching(/must be inserted as SAVED/) });
  });
});

describe("lines and payments of an open sale can be removed, and only of an open sale (owner connection)", () => {
  test("deleting one line of an open sale removes that line and leaves the other", async () => {
    const id = await openSale();
    const first = (await app().query(r5Line, [s.venueId, id, 1, s.r5, s.taxId])).rows[0].sale_line_id;
    const second = (await app().query(r5Line, [s.venueId, id, 2, s.r5, s.taxId])).rows[0].sale_line_id;
    const res = await owner().query("delete from sale_line where sale_line_id = $1", [first]);
    expect(res.rowCount).toBe(1);
    const left = (await owner().query("select sale_line_id from sale_line where sale_id = $1", [id])).rows.map((r) => r.sale_line_id);
    expect(left).toEqual([second]);
  });

  test("deleting a payment of an open sale removes it", async () => {
    const id = await openSale();
    await app().query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, 500, now())", [s.venueId, id, s.cash]);
    expect(await count("sale_payment", id)).toBe(1);
    const res = await owner().query("delete from sale_payment where sale_id = $1", [id]);
    expect(res.rowCount).toBe(1);
    expect(await count("sale_payment", id)).toBe(0);
  });

  test("deleting a line or a payment of a closed sale is refused and removes nothing", async () => {
    const r = await closeSale({ venueId: s.venueId, registerId: s.registerId, staffUserId: s.staffId, idempotencyKey: randomUUID(),
      lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }, now);
    if (!r.ok) throw new Error("setup failed");
    await expect(owner().query("delete from sale_line where sale_id = $1", [r.sale.saleId])).rejects.toThrow(/is CLOSED and its lines and payments cannot change/);
    await expect(owner().query("delete from sale_payment where sale_id = $1", [r.sale.saleId])).rejects.toThrow(/is CLOSED and its lines and payments cannot change/);
    expect(await count("sale_line", r.sale.saleId)).toBe(1);
    expect(await count("sale_payment", r.sale.saleId)).toBe(1);
  });

  test("deleting a line of a voided sale is refused", async () => {
    const id = await openSale();
    await app().query(r5Line, [s.venueId, id, 1, s.r5, s.taxId]);
    await app().query("update sale set status = 'VOIDED' where sale_id = $1", [id]);
    await expect(owner().query("delete from sale_line where sale_id = $1", [id])).rejects.toThrow(/is VOIDED and its lines and payments cannot change/);
    expect(await count("sale_line", id)).toBe(1);
  });

  test("the application login cannot delete a line at all", async () => {
    const id = await openSale();
    await app().query(r5Line, [s.venueId, id, 1, s.r5, s.taxId]);
    await expect(app().query("delete from sale_line where sale_id = $1", [id])).rejects.toMatchObject({ code: "42501" });
    expect(await count("sale_line", id)).toBe(1);
  });
});

describe("definer functions", () => {
  test("exactly one function in public runs with its owner's rights: sale_refuse_change_when_final", async () => {
    const rows = (await owner().query("select proname, prosecdef from pg_proc where pronamespace = 'public'::regnamespace order by 1")).rows;
    expect(rows.length).toBeGreaterThanOrEqual(9);
    expect(rows.filter((r) => r.prosecdef).map((r) => r.proname)).toEqual(["sale_refuse_change_when_final"]);
  });
});
