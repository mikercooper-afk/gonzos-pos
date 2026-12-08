// V2c (R3-5 with N3 and N4): rules the database enforces itself, so that a
// direct post by the application login cannot do what closeSale refuses:
// inactive product, payment type or staff, wrong-signed payments, invented
// totals on an open or voided sale, dates out of order, and a final sale with
// no audit event. Direct SQL as the application login unless a comment says
// otherwise.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closePool, getPool } from "../src/lib/db";
import { closeOwnerPool, ownerPool } from "./helpers/owner";
import { closeSale } from "../src/modules/sale/record";
import { seedVenue, type Seed } from "./helpers/seed";

let s: Seed;
const now = new Date("2026-12-08T19:30:00Z");
const T0 = "2026-12-08T10:00:00Z";
const T1 = "2026-12-08T11:00:00Z";
const T2 = "2026-12-08T12:00:00Z";
beforeAll(async () => { s = await seedVenue(); });
afterAll(async () => { await closePool(); await closeOwnerPool(); });

const app = () => getPool();
const owner = () => ownerPool();
const rule = { code: "23514" };

const openSale = async (opts: { returnFor?: string | null; staff?: string; createdAt?: string } = {}): Promise<string> =>
  (await app().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, request_hash, status, return_for, created_at) values ($1, $2, $3, $4, 'x', 'SAVED', $5, $6) returning sale_id",
    [s.venueId, s.registerId, opts.staff ?? s.staffId, randomUUID(), opts.returnFor ?? null, opts.createdAt ?? T0])).rows[0].sale_id;
// One R40 at the shelf price: ex-VAT 34.78000, tax 5.21700, due R40.00.
const line = (saleId: string, productId: string = s.r40, priceE5 = 3478000) =>
  app().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 1, $3, $4, 15000, 1000, $5, $5, $6)",
    [s.venueId, saleId, productId, s.taxId, priceE5, Math.round(priceE5 * 0.15)]);
const returnLine = (saleId: string, originalLine: string) =>
  app().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5, return_of_line) values ($1, $2, 1, $3, $4, 15000, -1000, 3478000, -3478000, -521700, $5)",
    [s.venueId, saleId, s.r40, s.taxId, originalLine]);
const pay = (saleId: string, typeId: string, cents: number, paidAt: string = T1) =>
  app().query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, $4, $5)", [s.venueId, saleId, typeId, cents, paidAt]);
const close = (saleId: string, sign: 1 | -1 = 1, saleDate: string = T2) =>
  app().query("update sale set status = 'CLOSED', sale_date = $2, total_price_e5 = $3, total_tax_e5 = $4, due_cents = $5 where sale_id = $1 returning invoice_number",
    [saleId, saleDate, sign * 3478000, sign * 521700, sign * 4000]);
const statusOf = async (saleId: string): Promise<string> => (await owner().query("select status from sale where sale_id = $1", [saleId])).rows[0].status;
const audits = async (since: string): Promise<{ action: string; actor_id: string; detail: Record<string, unknown>; occurred_at: Date }[]> =>
  (await owner().query("select action, actor_id, detail, occurred_at from audit_event where venue_id = $1 and audit_event_id > $2 order by audit_event_id", [s.venueId, since])).rows;
const auditMark = async (): Promise<string> => (await owner().query("select coalesce(max(audit_event_id), 0)::text as m from audit_event")).rows[0].m;
const soldR40 = async (): Promise<{ saleId: string; lineId: string }> => {
  const id = await openSale();
  await line(id);
  await pay(id, s.cash, 4000);
  await close(id);
  const lineId = (await owner().query("select sale_line_id from sale_line where sale_id = $1", [id])).rows[0].sale_line_id;
  return { saleId: id, lineId };
};

describe("inactive product, payment type and staff", () => {
  test("a line for an inactive product is refused, and the same line for an active product is stored", async () => {
    const id = await openSale();
    await expect(line(id, s.inactive, 1739000)).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/inactive/) });
    expect((await owner().query("select count(*)::int as n from sale_line where sale_id = $1", [id])).rows[0].n).toBe(0);
    await line(id);
    expect((await owner().query("select count(*)::int as n from sale_line where sale_id = $1", [id])).rows[0].n).toBe(1);
  });

  test("a product made inactive after it was sold can still be returned", async () => {
    // Owner connection: only the owner can add or deactivate a product.
    const productId = (await owner().query("insert into product (venue_id, sku, name, tax_id, price_excl_e5) values ($1, $2, $2, $3, 3478000) returning product_id", [s.venueId, `GONE-${randomUUID()}`, s.taxId])).rows[0].product_id;
    const sold = await openSale();
    await line(sold, productId);
    await pay(sold, s.cash, 4000);
    await close(sold);
    const lineId = (await owner().query("select sale_line_id from sale_line where sale_id = $1", [sold])).rows[0].sale_line_id;
    await owner().query("update product set active = false where product_id = $1", [productId]);
    const ret = await openSale({ returnFor: sold });
    await app().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5, return_of_line) values ($1, $2, 1, $3, $4, 15000, -1000, 3478000, -3478000, -521700, $5)",
      [s.venueId, ret, productId, s.taxId, lineId]);
    await pay(ret, s.cash, -4000);
    await close(ret, -1);
    expect(await statusOf(ret)).toBe("CLOSED");
  });

  test("a payment by an inactive payment type is refused, positive or negative, and an active one is stored", async () => {
    const id = await openSale();
    await line(id);
    await expect(pay(id, s.inactiveType, 4000)).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/inactive/) });
    await expect(pay(id, s.inactiveType, -100)).rejects.toMatchObject(rule);
    expect((await owner().query("select count(*)::int as n from sale_payment where sale_id = $1", [id])).rows[0].n).toBe(0);
    await pay(id, s.card, 4000);
    await close(id);
    expect(await statusOf(id)).toBe("CLOSED");
  });

  test("a sale cannot be opened for inactive staff, and can for active staff of the same venue", async () => {
    // Owner connection: only the owner manages staff.
    const add = async (active: boolean): Promise<string> =>
      (await owner().query("insert into staff_user (venue_id, display_name, role, active) values ($1, $2, 'cashier', $3) returning staff_user_id", [s.venueId, `Staff ${randomUUID()}`, active])).rows[0].staff_user_id;
    const gone = await add(false);
    const here = await add(true);
    const before = (await owner().query("select count(*)::int as n from sale where venue_id = $1", [s.venueId])).rows[0].n;
    await expect(openSale({ staff: gone })).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/inactive/) });
    expect((await owner().query("select count(*)::int as n from sale where venue_id = $1", [s.venueId])).rows[0].n).toBe(before);
    await openSale({ staff: here });
    expect((await owner().query("select count(*)::int as n from sale where venue_id = $1", [s.venueId])).rows[0].n).toBe(before + 1);
  });

  test("the owner is bound by the same three rules", async () => {
    const id = await openSale();
    await expect(owner().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 1, $3, $4, 15000, 1000, 1739000, 1739000, 260850)", [s.venueId, id, s.inactive, s.taxId])).rejects.toMatchObject(rule);
    await expect(owner().query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, 100, $4)", [s.venueId, id, s.inactiveType, T1])).rejects.toMatchObject(rule);
    const gone = (await owner().query("insert into staff_user (venue_id, display_name, role, active) values ($1, $2, 'cashier', false) returning staff_user_id", [s.venueId, `Staff ${randomUUID()}`])).rows[0].staff_user_id;
    await expect(owner().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, created_at) values ($1, $2, $3, $4, 'SAVED', $5)", [s.venueId, s.registerId, gone, randomUUID(), T0])).rejects.toMatchObject(rule);
  });
});

describe("payment signs at close", () => {
  test("on a sale, a negative payment that is not cash is refused; the same amounts with cash change close", async () => {
    const bad = await openSale();
    await line(bad);
    await pay(bad, s.cash, 5000);
    await pay(bad, s.card, -1000);
    await expect(close(bad)).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/negative payment/) });
    expect(await statusOf(bad)).toBe("SAVED");
    const good = await openSale();
    await line(good);
    await pay(good, s.card, 5000);
    await pay(good, s.cash, -1000);
    await close(good);
    expect(await statusOf(good)).toBe("CLOSED");
  });

  test("on a refund, a positive payment is refused; negative payments by any active type close", async () => {
    const sold = await soldR40();
    const bad = await openSale({ returnFor: sold.saleId });
    await returnLine(bad, sold.lineId);
    await pay(bad, s.card, -5000);
    await pay(bad, s.cash, 1000);
    await expect(close(bad, -1)).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/positive payment/) });
    expect(await statusOf(bad)).toBe("SAVED");
    const sold2 = await soldR40();
    const good = await openSale({ returnFor: sold2.saleId });
    await returnLine(good, sold2.lineId);
    await pay(good, s.card, -4000);
    await close(good, -1);
    expect(await statusOf(good)).toBe("CLOSED");
  });
});

describe("totals on open and voided sales", () => {
  test.each(["total_price_e5", "total_tax_e5", "due_cents"])("an open sale cannot store %s", async (column) => {
    const id = await openSale();
    await line(id);
    for (const value of [1, -1]) {
      await expect(app().query(`update sale set ${column} = $2 where sale_id = $1`, [id, value])).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/open sale has no totals/) });
    }
    const row = (await owner().query("select total_price_e5::int as p, total_tax_e5::int as t, due_cents::int as d from sale where sale_id = $1", [id])).rows[0];
    expect(row).toEqual({ p: 0, t: 0, d: 0 });
  });

  test.each(["total_price_e5", "total_tax_e5", "due_cents"])("a sale cannot be voided with %s set", async (column) => {
    const id = await openSale();
    await line(id);
    for (const value of [1, -1]) {
      await expect(app().query(`update sale set status = 'VOIDED', ${column} = $2 where sale_id = $1`, [id, value])).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/voided sale has no totals/) });
    }
    expect(await statusOf(id)).toBe("SAVED");
    await app().query("update sale set status = 'VOIDED' where sale_id = $1", [id]);
    const row = (await owner().query("select status, total_price_e5::int as p, total_tax_e5::int as t, due_cents::int as d from sale where sale_id = $1", [id])).rows[0];
    expect(row).toEqual({ status: "VOIDED", p: 0, t: 0, d: 0 });
  });
});

describe("dates in order", () => {
  test("a payment cannot be dated before its sale was opened; the same instant is accepted", async () => {
    const id = await openSale({ createdAt: T1 });
    await line(id);
    await expect(pay(id, s.cash, 4000, T0)).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/before the sale was opened/) });
    await expect(pay(id, s.cash, 4000, "2026-12-08T10:59:59.999Z")).rejects.toMatchObject(rule);
    await pay(id, s.cash, 4000, T1);
    await close(id, 1, T1);
    expect(await statusOf(id)).toBe("CLOSED");
  });

  test("a sale cannot close before it was opened", async () => {
    const id = await openSale({ createdAt: T1 });
    await line(id);
    await pay(id, s.cash, 4000, T1);
    await expect(close(id, 1, T0)).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/sale date is before/) });
    expect(await statusOf(id)).toBe("SAVED");
  });

  test("a sale cannot close before its last payment, whichever payment was stored last", async () => {
    for (const order of [[T1, T2], [T2, T1]]) {
      const id = await openSale({ createdAt: T0 });
      await line(id);
      await pay(id, s.cash, 1000, order[0]);
      await pay(id, s.card, 3000, order[1]);
      await expect(close(id, 1, "2026-12-08T11:59:59.999Z")).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/sale date is before/) });
      expect(await statusOf(id)).toBe("SAVED");
      await close(id, 1, T2);
      expect(await statusOf(id)).toBe("CLOSED");
    }
  });
});

// The two survivors of the mutation passes (builder m19 and m23, reviewer M15
// and M9). Added after review 13, so not seen by that reviewer.
describe("a sale with nothing due", () => {
  // Owner connection: only the owner can add a product.
  const freeProduct = async (): Promise<string> =>
    (await owner().query("insert into product (venue_id, sku, name, tax_id, price_excl_e5) values ($1, $2, $2, $3, 0) returning product_id", [s.venueId, `FREE-${randomUUID()}`, s.taxId])).rows[0].product_id;
  const freeLine = (saleId: string, productId: string) => line(saleId, productId, 0);
  const closeFree = (saleId: string, saleDate: string) =>
    app().query("update sale set status = 'CLOSED', sale_date = $2, total_price_e5 = 0, total_tax_e5 = 0, due_cents = 0 where sale_id = $1", [saleId, saleDate]);

  test("with no payments it still cannot close before it was opened; the same instant closes", async () => {
    const id = await openSale({ createdAt: T1 });
    await freeLine(id, await freeProduct());
    await expect(closeFree(id, T0)).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/sale date is before/) });
    expect(await statusOf(id)).toBe("SAVED");
    await closeFree(id, T1);
    expect(await statusOf(id)).toBe("CLOSED");
  });

  test("it is settled as a sale, not as a refund: a tender with cash change closes, a negative card payment does not", async () => {
    const product = await freeProduct();
    const bad = await openSale();
    await freeLine(bad, product);
    await pay(bad, s.cash, 500);
    await pay(bad, s.card, -500);
    await expect(closeFree(bad, T2)).rejects.toMatchObject({ ...rule, message: expect.stringMatching(/negative payment/) });
    expect(await statusOf(bad)).toBe("SAVED");
    const good = await openSale();
    await freeLine(good, product);
    await pay(good, s.card, 500);
    await pay(good, s.cash, -500);
    await closeFree(good, T2);
    expect(await statusOf(good)).toBe("CLOSED");
  });
});

describe("a final sale always has its audit event", () => {
  test("a direct close writes one sale.closed event with the staff member, the sale date and the stored figures", async () => {
    const mark = await auditMark();
    const id = await openSale();
    await line(id);
    await pay(id, s.card, 5000);
    await pay(id, s.cash, -1000);
    expect(await audits(mark)).toEqual([]);
    const invoice = Number((await close(id)).rows[0].invoice_number);
    const rows = await audits(mark);
    expect(rows.length).toBe(1);
    expect(rows[0]!.action).toBe("sale.closed");
    expect(rows[0]!.actor_id).toBe(s.staffId);
    expect(rows[0]!.occurred_at.toISOString()).toBe(new Date(T2).toISOString());
    expect(rows[0]!.detail).toEqual({ lines: 1, payments: 2, due_cents: 4000, invoice_number: invoice });
  });

  test("a direct refund writes one sale.returned event with a negative amount", async () => {
    const sold = await soldR40();
    const mark = await auditMark();
    const ret = await openSale({ returnFor: sold.saleId });
    await returnLine(ret, sold.lineId);
    await pay(ret, s.cash, -4000);
    const invoice = Number((await close(ret, -1)).rows[0].invoice_number);
    const rows = await audits(mark);
    expect(rows.map((r) => [r.action, r.actor_id, r.detail])).toEqual([["sale.returned", s.staffId, { lines: 1, payments: 1, due_cents: -4000, invoice_number: invoice }]]);
  });

  test("a void writes one sale.voided event; a change that leaves the sale open writes none", async () => {
    const id = await openSale();
    await line(id);
    const mark = await auditMark();
    await app().query("update sale set status = 'SAVED' where sale_id = $1", [id]);
    expect(await audits(mark)).toEqual([]);
    await app().query("update sale set status = 'VOIDED' where sale_id = $1", [id]);
    const rows = await audits(mark);
    expect(rows.map((r) => [r.action, r.actor_id, r.detail])).toEqual([["sale.voided", s.staffId, { lines: 1 }]]);
    expect(Math.abs(rows[0]!.occurred_at.getTime() - Date.now())).toBeLessThan(60_000);
  });

  test("a refused close writes no event", async () => {
    const id = await openSale();
    await line(id);
    await pay(id, s.cash, 3999);
    const mark = await auditMark();
    await expect(close(id)).rejects.toMatchObject(rule);
    expect(await audits(mark)).toEqual([]);
  });

  test("closeSale still ends with exactly one event, for a sale and for a return", async () => {
    const mark = await auditMark();
    const sold = await closeSale({ venueId: s.venueId, registerId: s.registerId, staffUserId: s.staffId, idempotencyKey: randomUUID(),
      lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 5000n }] }, now);
    if (!sold.ok) throw new Error(sold.fault);
    const ret = await closeSale({ venueId: s.venueId, registerId: s.registerId, staffUserId: s.staffId, idempotencyKey: randomUUID(), returnFor: sold.sale.saleId,
      lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] }, now);
    if (!ret.ok) throw new Error(ret.fault);
    const rows = await audits(mark);
    expect(rows.map((r) => [r.action, r.detail, r.occurred_at.toISOString()])).toEqual([
      ["sale.closed", { lines: 1, payments: 2, due_cents: 4000, invoice_number: Number(sold.sale.invoiceNumber) }, now.toISOString()],
      ["sale.returned", { lines: 1, payments: 1, due_cents: -4000, invoice_number: Number(ret.sale.invoiceNumber) }, now.toISOString()],
    ]);
  });
});
