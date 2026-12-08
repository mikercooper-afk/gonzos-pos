import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closePool, getPool, withTransaction } from "../src/lib/db";
import { closeSale, type CloseSaleInput } from "../src/modules/sale/record";
import { counts, seedVenue, type Seed } from "./helpers/seed";

let s: Seed;
const now = new Date("2026-12-08T18:30:00Z");
const base = (over: Partial<CloseSaleInput>): CloseSaleInput => ({
  venueId: s.venueId, registerId: s.registerId, staffUserId: s.staffId, idempotencyKey: randomUUID(), lines: [], tenders: [], ...over,
});

beforeAll(async () => { s = await seedVenue(); });
afterAll(closePool);

describe("closing a sale", () => {
  test("five R30 items: totals as Lightspeed, change as a negative Cash payment, one audit event", async () => {
    const before = await counts(s.venueId);
    const r = await closeSale(base({ lines: [{ productId: s.r30, quantityMilli: 5000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 20000n }] }), now);
    expect(r).toMatchObject({ ok: true, sale: { totalPriceE5: 13045000n, totalTaxE5: 1956750n, dueCents: 15002n, changeCents: 4998n, replayed: false } });
    if (!r.ok) return;
    const db = getPool();
    const sale = (await db.query("select status, invoice_number, sale_date, created_at, total_price_e5, total_tax_e5, due_cents from sale where sale_id = $1", [r.sale.saleId])).rows[0];
    expect(sale).toEqual({ status: "CLOSED", invoice_number: String(r.sale.invoiceNumber), sale_date: now, created_at: now, total_price_e5: "13045000", total_tax_e5: "1956750", due_cents: "15002" });
    const lines = (await db.query("select sequence, product_id, tax_id, quantity_milli, unit_price_e5, unit_discount_e5, price_e5, tax_e5 from sale_line where sale_id = $1", [r.sale.saleId])).rows;
    expect(lines).toEqual([{ sequence: 1, product_id: s.r30, tax_id: s.taxId, quantity_milli: "5000", unit_price_e5: "2609000", unit_discount_e5: "0", price_e5: "13045000", tax_e5: "1956750" }]);
    const pays = (await db.query("select payment_type_id, amount_cents, paid_at from sale_payment where sale_id = $1 order by amount_cents desc", [r.sale.saleId])).rows;
    expect(pays).toEqual([{ payment_type_id: s.cash, amount_cents: "20000", paid_at: now }, { payment_type_id: s.cash, amount_cents: "-4998", paid_at: now }]);
    const audit = (await db.query("select actor_id, action, detail, occurred_at from audit_event where venue_id = $1 order by audit_event_id desc limit 1", [s.venueId])).rows[0];
    expect(audit).toEqual({ actor_id: s.staffId, action: "sale.closed", detail: { lines: 1, payments: 2, due_cents: 15002, invoice_number: Number(r.sale.invoiceNumber) }, occurred_at: now });
    const after = await counts(s.venueId);
    expect(after).toEqual({ sales: before.sales! + 1, lines: before.lines! + 1, payments: before.payments! + 2, audits: before.audits! + 1, sequence: before.sequence! + 1 });
  });

  test("invoice numbers run in sequence on the register", async () => {
    const a = await closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.card, amountCents: 4000n }] }), now);
    const b = await closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.card, amountCents: 4000n }] }), now);
    expect(a.ok && b.ok && b.sale.invoiceNumber - a.sale.invoiceNumber).toBe(1n);
  });

  test("card overpayment gives cash back, as Lightspeed records it", async () => {
    const r = await closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.card, amountCents: 6500n }] }), now);
    expect(r).toMatchObject({ ok: true, sale: { dueCents: 4000n, changeCents: 2500n } });
    if (!r.ok) return;
    const pays = (await getPool().query("select payment_type_id, amount_cents from sale_payment where sale_id = $1 order by amount_cents desc", [r.sale.saleId])).rows;
    expect(pays).toEqual([{ payment_type_id: s.card, amount_cents: "6500" }, { payment_type_id: s.cash, amount_cents: "-2500" }]);
  });

  test("mixed tax rates, a discount and a split tender", async () => {
    const r = await closeSale(base({
      lines: [{ productId: s.r40, quantityMilli: 1000n, unitDiscountE5: 608695n }, { productId: s.noTax, quantityMilli: 2000n }],
      tenders: [{ paymentTypeId: s.cash, amountCents: 2000n }, { paymentTypeId: s.card, amountCents: 3300n }],
    }), now);
    // 28.69305 + tax 4.30396 = 32.99701; plus 20.00 no tax = 52.99701, due R53.00
    expect(r).toMatchObject({ ok: true, sale: { totalPriceE5: 4869305n, totalTaxE5: 430396n, dueCents: 5300n, changeCents: 0n } });
    if (!r.ok) return;
    const lines = (await getPool().query("select sequence, unit_price_e5, unit_discount_e5, tax_id from sale_line where sale_id = $1 order by sequence", [r.sale.saleId])).rows;
    expect(lines).toEqual([{ sequence: 1, unit_price_e5: "2869305", unit_discount_e5: "608695", tax_id: s.taxId }, { sequence: 2, unit_price_e5: "1000000", unit_discount_e5: "0", tax_id: s.noTaxId }]);
  });

  test("the same request sent twice posts once", async () => {
    const input = base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 5000n }] });
    const first = await closeSale(input, now);
    const before = await counts(s.venueId);
    const second = await closeSale(input, new Date("2026-12-08T19:00:00Z"));
    expect(first.ok && second.ok && second.sale).toEqual(first.ok && { ...first.sale, replayed: true });
    expect(await counts(s.venueId)).toEqual(before);
  });

  test("a return is a new sale with negative quantity and a negative payment", async () => {
    const sold = await closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 2000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 7999n }] }), now);
    expect(sold).toMatchObject({ ok: true, sale: { dueCents: 7999n } });
    if (!sold.ok) return;
    const ret = await closeSale(base({ returnFor: sold.sale.saleId, lines: [{ productId: s.r40, quantityMilli: -2000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -7999n }] }), now);
    expect(ret).toMatchObject({ ok: true, sale: { totalPriceE5: -6956000n, totalTaxE5: -1043400n, dueCents: -7999n, changeCents: 0n } });
    if (!ret.ok) return;
    const row = (await getPool().query("select return_for, status from sale where sale_id = $1", [ret.sale.saleId])).rows[0];
    expect(row).toEqual({ return_for: sold.sale.saleId, status: "CLOSED" });
    const audit = (await getPool().query("select action from audit_event where venue_id = $1 order by audit_event_id desc limit 1", [s.venueId])).rows[0];
    expect(audit.action).toBe("sale.returned");
  });
});

describe("refusals write nothing", () => {
  const cases: [string, () => Partial<CloseSaleInput>, string][] = [
    ["no lines", () => ({ tenders: [{ paymentTypeId: s.cash, amountCents: 100n }] }), "no_lines"],
    ["zero quantity", () => ({ lines: [{ productId: s.r40, quantityMilli: 0n }] }), "zero_quantity"],
    ["unknown product", () => ({ lines: [{ productId: randomUUID(), quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }), "unknown_product"],
    ["inactive product", () => ({ lines: [{ productId: s.inactive, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 2000n }] }), "inactive_product"],
    ["discount above price", () => ({ lines: [{ productId: s.r5, quantityMilli: 1000n, unitDiscountE5: 435001n }], tenders: [] }), "invalid_discount"],
    ["negative discount", () => ({ lines: [{ productId: s.r5, quantityMilli: 1000n, unitDiscountE5: -1n }], tenders: [{ paymentTypeId: s.cash, amountCents: 500n }] }), "invalid_discount"],
    ["unknown register", () => ({ registerId: randomUUID(), lines: [{ productId: s.r5, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 500n }] }), "unknown_register"],
    ["unknown payment type", () => ({ lines: [{ productId: s.r5, quantityMilli: 1000n }], tenders: [{ paymentTypeId: randomUUID(), amountCents: 500n }] }), "unknown_payment_type"],
    ["inactive payment type", () => ({ lines: [{ productId: s.r5, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.inactiveType, amountCents: 500n }] }), "inactive_payment_type"],
    ["underpaid", () => ({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 3999n }] }), "underpaid"],
    ["no tender", () => ({ lines: [{ productId: s.r40, quantityMilli: 1000n }] }), "underpaid"],
    ["negative tender on a sale", () => ({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] }), "invalid_tender"],
    ["return of a sale that does not exist", () => ({ returnFor: randomUUID(), lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] }), "unknown_original_sale"],
  ];
  test.each(cases)("%s", async (_name, over, fault) => {
    const before = await counts(s.venueId);
    expect(await closeSale(base(over()), now)).toEqual({ ok: false, fault });
    expect(await counts(s.venueId)).toEqual(before);
  });

  test("another venue's product, register and payment type are refused", async () => {
    const other = await seedVenue();
    const before = [await counts(s.venueId), await counts(other.venueId)];
    expect(await closeSale(base({ lines: [{ productId: other.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }), now)).toEqual({ ok: false, fault: "unknown_product" });
    expect(await closeSale(base({ registerId: other.registerId, lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }), now)).toEqual({ ok: false, fault: "unknown_register" });
    expect(await closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: other.cash, amountCents: 4000n }] }), now)).toEqual({ ok: false, fault: "unknown_payment_type" });
    expect([await counts(s.venueId), await counts(other.venueId)]).toEqual(before);
  });

  test("a return against another venue's sale is refused", async () => {
    const other = await seedVenue();
    const theirs = await closeSale({ venueId: other.venueId, registerId: other.registerId, staffUserId: other.staffId, idempotencyKey: randomUUID(), lines: [{ productId: other.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: other.cash, amountCents: 4000n }] }, now);
    expect(theirs.ok).toBe(true);
    if (!theirs.ok) return;
    const before = await counts(s.venueId);
    const r = await closeSale(base({ returnFor: theirs.sale.saleId, lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] }), now);
    expect(r).toEqual({ ok: false, fault: "unknown_original_sale" });
    expect(await counts(s.venueId)).toEqual(before);
  });

  test("change is refused when the only cash payment type is inactive", async () => {
    const v = await seedVenue({ cashActive: false });
    const before = await counts(v.venueId);
    const r = await closeSale({ venueId: v.venueId, registerId: v.registerId, staffUserId: v.staffId, idempotencyKey: randomUUID(), lines: [{ productId: v.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: v.card, amountCents: 5000n }] }, now);
    expect(r).toEqual({ ok: false, fault: "no_cash_type_for_change" });
    expect(await counts(v.venueId)).toEqual(before);
  });

  test("change is refused when the venue has no cash payment type", async () => {
    const v = await seedVenue({ withCash: false });
    const before = await counts(v.venueId);
    const r = await closeSale({ venueId: v.venueId, registerId: v.registerId, staffUserId: v.staffId, idempotencyKey: randomUUID(), lines: [{ productId: v.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: v.card, amountCents: 5000n }] }, now);
    expect(r).toEqual({ ok: false, fault: "no_cash_type_for_change" });
    expect(await counts(v.venueId)).toEqual(before);
  });
});

describe("a closed sale never changes", () => {
  let saleId: string;
  beforeAll(async () => {
    const r = await closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }), now);
    if (!r.ok) throw new Error("setup failed");
    saleId = r.sale.saleId;
  });
  const statements: [string, string, unknown[]][] = [
    ["update the sale", "update sale set note = 'changed' where sale_id = $1", []],
    ["reopen the sale", "update sale set status = 'SAVED', invoice_number = null, sale_date = null where sale_id = $1", []],
    ["delete the sale", "delete from sale where sale_id = $1", []],
    ["change a line", "update sale_line set quantity_milli = 9000 where sale_id = $1", []],
    ["delete a line", "delete from sale_line where sale_id = $1", []],
    ["change a payment", "update sale_payment set amount_cents = 1 where sale_id = $1", []],
    ["delete a payment", "delete from sale_payment where sale_id = $1", []],
  ];
  test.each(statements)("the owner cannot %s", async (_n, sql) => {
    await expect(getPool().query(sql, [saleId])).rejects.toMatchObject({ code: "42501" });
  });
  test.each(statements)("the app role cannot %s", async (_n, sql) => {
    await expect(withTransaction((c) => c.query(sql, [saleId]))).rejects.toMatchObject({ code: "42501" });
  });
  test("nobody can add a line or a payment to it", async () => {
    await expect(getPool().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 99, $3, $4, 1000, 1, 1, 0)", [s.venueId, saleId, s.r5, s.taxId])).rejects.toMatchObject({ code: "42501" });
    await expect(getPool().query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, 100, now())", [s.venueId, saleId, s.cash])).rejects.toMatchObject({ code: "42501" });
  });
  test("the stored sale is unchanged after all of that", async () => {
    const row = (await getPool().query("select status, note, due_cents, (select count(*) from sale_line where sale_id = $1)::int as lines, (select count(*) from sale_payment where sale_id = $1)::int as pays from sale where sale_id = $1", [saleId])).rows[0];
    expect(row).toEqual({ status: "CLOSED", note: "", due_cents: "4000", lines: 1, pays: 1 });
  });
});
