import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closePool, withTransaction } from "../src/lib/db";
import { closeOwnerPool, ownerPool } from "./helpers/owner";
import { closeSale, type CloseSaleInput } from "../src/modules/sale/record";
import { counts, seedVenue, type Seed } from "./helpers/seed";

let s: Seed;
const now = new Date("2026-12-08T18:30:00Z");
const base = (over: Partial<CloseSaleInput>): CloseSaleInput => ({
  venueId: s.venueId, registerId: s.registerId, staffUserId: s.staffId, idempotencyKey: randomUUID(), lines: [], tenders: [], ...over,
});

beforeAll(async () => { s = await seedVenue(); });
afterAll(async () => { await closePool(); await closeOwnerPool(); });

describe("closing a sale", () => {
  test("five R30 items: totals as Lightspeed, change as a negative Cash payment, one audit event", async () => {
    const before = await counts(s.venueId);
    const r = await closeSale(base({ lines: [{ productId: s.r30, quantityMilli: 5000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 20000n }] }), now);
    expect(r).toMatchObject({ ok: true, sale: { totalPriceE5: 13045000n, totalTaxE5: 1956750n, dueCents: 15002n, changeCents: 4998n, replayed: false } });
    if (!r.ok) return;
    const db = ownerPool();
    const sale = (await db.query("select status, invoice_number, sale_date, created_at, total_price_e5, total_tax_e5, due_cents from sale where sale_id = $1", [r.sale.saleId])).rows[0];
    expect(sale).toEqual({ status: "CLOSED", invoice_number: String(r.sale.invoiceNumber), sale_date: now, created_at: now, total_price_e5: "13045000", total_tax_e5: "1956750", due_cents: "15002" });
    const lines = (await db.query("select sequence, product_id, tax_id, quantity_milli, unit_price_e5, unit_discount_e5, price_e5, tax_e5 from sale_line where sale_id = $1", [r.sale.saleId])).rows;
    expect(lines).toEqual([{ sequence: 1, product_id: s.r30, tax_id: s.taxId, quantity_milli: "5000", unit_price_e5: "2609000", unit_discount_e5: "0", price_e5: "13045000", tax_e5: "1956750" }]);
    const pays = (await db.query("select payment_type_id, amount_cents, paid_at from sale_payment where sale_id = $1 order by amount_cents desc", [r.sale.saleId])).rows;
    expect(pays).toEqual([{ payment_type_id: s.cash, amount_cents: "20000", paid_at: now }, { payment_type_id: s.cash, amount_cents: "-4998", paid_at: now }]);
    const audit = (await db.query("select actor_id, action, detail, occurred_at from audit_event where venue_id = $1 order by audit_event_id desc limit 1", [s.venueId])).rows[0];
    expect(audit).toEqual({ actor_id: s.staffId, action: "sale.closed", detail: { lines: 1, payments: 2, due_cents: 15002, invoice_number: Number(r.sale.invoiceNumber) }, occurred_at: now });
    const after = await counts(s.venueId);
    expect(after).toEqual({ sales: before.sales + 1, lines: before.lines + 1, payments: before.payments + 2, audits: before.audits + 1, sequence: String(BigInt(before.sequence) + 1n) });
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
    const pays = (await ownerPool().query("select payment_type_id, amount_cents from sale_payment where sale_id = $1 order by amount_cents desc", [r.sale.saleId])).rows;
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
    const lines = (await ownerPool().query("select sequence, unit_price_e5, unit_discount_e5, tax_id from sale_line where sale_id = $1 order by sequence", [r.sale.saleId])).rows;
    expect(lines).toEqual([{ sequence: 1, unit_price_e5: "2869305", unit_discount_e5: "608695", tax_id: s.taxId }, { sequence: 2, unit_price_e5: "1000000", unit_discount_e5: "0", tax_id: s.noTaxId }]);
  });

  test("the same request sent twice posts once", async () => {
    const input = base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 5000n }] });
    const first = await closeSale(input, now);
    const before = await counts(s.venueId);
    const second = await closeSale(input, new Date("2026-12-08T19:00:00Z"));
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.sale.replayed).toBe(false);
    expect(second.sale).toEqual({ ...first.sale, replayed: true });
    expect(await counts(s.venueId)).toEqual(before);
  });

  test("a return is a new sale with negative quantity and a negative payment", async () => {
    const sold = await closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 2000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 7999n }] }), now);
    expect(sold).toMatchObject({ ok: true, sale: { dueCents: 7999n } });
    if (!sold.ok) return;
    const ret = await closeSale(base({ returnFor: sold.sale.saleId, lines: [{ productId: s.r40, quantityMilli: -2000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -7999n }] }), now);
    expect(ret).toMatchObject({ ok: true, sale: { totalPriceE5: -6956000n, totalTaxE5: -1043400n, dueCents: -7999n, changeCents: 0n } });
    if (!ret.ok) return;
    const row = (await ownerPool().query("select return_for, status from sale where sale_id = $1", [ret.sale.saleId])).rows[0];
    expect(row).toEqual({ return_for: sold.sale.saleId, status: "CLOSED" });
    const audit = (await ownerPool().query("select action from audit_event where venue_id = $1 order by audit_event_id desc limit 1", [s.venueId])).rows[0];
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
    await expect(ownerPool().query(sql, [saleId])).rejects.toMatchObject({ code: "42501" });
  });
  test.each(statements)("the app role cannot %s", async (_n, sql) => {
    await expect(withTransaction((c) => c.query(sql, [saleId]))).rejects.toMatchObject({ code: "42501" });
  });
  test("nobody can add a line or a payment to it", async () => {
    await expect(ownerPool().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 99, $3, $4, 15000, 1000, 435000, 435000, 65250)", [s.venueId, saleId, s.r5, s.taxId])).rejects.toMatchObject({ code: "42501" });
    await expect(ownerPool().query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, 100, now())", [s.venueId, saleId, s.cash])).rejects.toMatchObject({ code: "42501" });
  });
  test("the stored sale is unchanged after all of that", async () => {
    const row = (await ownerPool().query("select status, note, due_cents, (select count(*) from sale_line where sale_id = $1)::int as lines, (select count(*) from sale_payment where sale_id = $1)::int as pays from sale where sale_id = $1", [saleId])).rows[0];
    expect(row).toEqual({ status: "CLOSED", note: "", due_cents: "4000", lines: 1, pays: 1 });
  });
});

describe("returns are tied to the original sale", () => {
  const sell = async (lines: CloseSaleInput["lines"], cents: bigint) => {
    const r = await closeSale(base({ lines, tenders: [{ paymentTypeId: s.cash, amountCents: cents }] }), now);
    if (!r.ok) throw new Error(`setup sale failed: ${r.fault}`);
    return r.sale;
  };
  const refund = (returnFor: string, lines: CloseSaleInput["lines"], cents: bigint) =>
    closeSale(base({ returnFor, lines, tenders: cents === 0n ? [] : [{ paymentTypeId: s.cash, amountCents: cents }] }), now);
  const refused = async (run: () => Promise<unknown>, fault: string) => {
    const before = await counts(s.venueId);
    expect(await run()).toEqual({ ok: false, fault });
    expect(await counts(s.venueId)).toEqual(before);
  };

  test("partial returns add up to the original and no further", async () => {
    const sold = await sell([{ productId: s.r40, quantityMilli: 3000n }], 12000n); // 3 x 34.78 + tax = 119.991, due R119.99
    expect(sold.dueCents).toBe(11999n);
    expect(await refund(sold.saleId, [{ productId: s.r40, quantityMilli: -1000n }], -4000n)).toMatchObject({ ok: true, sale: { dueCents: -4000n } });
    expect(await refund(sold.saleId, [{ productId: s.r40, quantityMilli: -2000n }], -7999n)).toMatchObject({ ok: true, sale: { dueCents: -7999n } });
    await refused(() => refund(sold.saleId, [{ productId: s.r40, quantityMilli: -1000n }], -4000n), "exceeds_original");
    await refused(() => refund(sold.saleId, [{ productId: s.r40, quantityMilli: -1n }], 0n), "exceeds_original");
  });

  test("returning more than was sold is refused", async () => {
    const sold = await sell([{ productId: s.r40, quantityMilli: 1000n }], 4000n);
    await refused(() => refund(sold.saleId, [{ productId: s.r40, quantityMilli: -5000n }], -19999n), "exceeds_original");
    await refused(() => refund(sold.saleId, [{ productId: s.r40, quantityMilli: -600n }, { productId: s.r40, quantityMilli: -600n }], -4800n), "exceeds_original");
  });

  test("a product that was not on the original is refused", async () => {
    const sold = await sell([{ productId: s.r40, quantityMilli: 1000n }], 4000n);
    await refused(() => refund(sold.saleId, [{ productId: s.r30, quantityMilli: -1000n }], -3000n), "not_on_original");
  });

  test("a return of a return is refused", async () => {
    const sold = await sell([{ productId: s.r40, quantityMilli: 1000n }], 4000n);
    const ret = await refund(sold.saleId, [{ productId: s.r40, quantityMilli: -1000n }], -4000n);
    expect(ret.ok).toBe(true);
    if (!ret.ok) return;
    await refused(() => refund(ret.sale.saleId, [{ productId: s.r40, quantityMilli: -1000n }], -4000n), "unknown_original_sale");
  });

  test("a return must have only negative lines, and a sale only positive ones", async () => {
    const sold = await sell([{ productId: s.r40, quantityMilli: 2000n }], 7999n);
    await refused(() => refund(sold.saleId, [{ productId: s.r40, quantityMilli: 1000n }], 4000n), "return_line_not_negative");
    await refused(() => refund(sold.saleId, [{ productId: s.r40, quantityMilli: -1000n }, { productId: s.r40, quantityMilli: 1000n }], 0n), "return_line_not_negative");
    await refused(() => closeSale(base({ lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] }), now), "return_needs_original");
    await refused(() => closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 1000n }, { productId: s.r40, quantityMilli: -1000n }], tenders: [] }), now), "return_needs_original");
  });

  test("a discount cannot be given on a return line", async () => {
    const sold = await sell([{ productId: s.r40, quantityMilli: 1000n }], 4000n);
    await refused(() => refund(sold.saleId, [{ productId: s.r40, quantityMilli: -1000n, unitDiscountE5: 1n }], -4000n), "invalid_discount");
  });

  test("a return refunds what was paid, at the original price and discount, even after a price change", async () => {
    const v = await seedVenue();
    const mk = (over: Partial<CloseSaleInput>): CloseSaleInput => ({ venueId: v.venueId, registerId: v.registerId, staffUserId: v.staffId, idempotencyKey: randomUUID(), lines: [], tenders: [], ...over });
    const sold = await closeSale(mk({ lines: [{ productId: v.r40, quantityMilli: 1000n, unitDiscountE5: 608695n }], tenders: [{ paymentTypeId: v.cash, amountCents: 3300n }] }), now);
    expect(sold).toMatchObject({ ok: true, sale: { dueCents: 3300n } }); // 28.69305 + 4.30396 = 32.99701
    if (!sold.ok) return;
    await ownerPool().query("update product set price_excl_e5 = 9999999, active = false where product_id = $1", [v.r40]);
    const ret = await closeSale(mk({ returnFor: sold.sale.saleId, lines: [{ productId: v.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: v.cash, amountCents: -3300n }] }), now);
    expect(ret).toMatchObject({ ok: true, sale: { totalPriceE5: -2869305n, totalTaxE5: -430396n, dueCents: -3300n } });
    if (!ret.ok) return;
    const line = (await ownerPool().query("select unit_price_e5, unit_discount_e5, quantity_milli, return_of_line = (select sale_line_id from sale_line where sale_id = $2) as points_at_original from sale_line where sale_id = $1", [ret.sale.saleId, sold.sale.saleId])).rows[0];
    expect(line).toEqual({ unit_price_e5: "2869305", unit_discount_e5: "608695", quantity_milli: "-1000", points_at_original: true });
  });

  test("a return spread over two original lines of the same product is split line by line", async () => {
    const sold = await sell([{ productId: s.r5, quantityMilli: 1000n }, { productId: s.r5, quantityMilli: 2000n, unitDiscountE5: 100000n }], 1271n);
    // 4.35 + 0.6525 = 5.0025; 2 x 3.35 = 6.70 + 1.005 = 7.705; total 12.7075, due R12.71
    expect(sold.dueCents).toBe(1271n);
    const ret = await refund(sold.saleId, [{ productId: s.r5, quantityMilli: -2500n }], -1078n);
    // returns 1 at 4.35 and 1.5 at 3.35: -(4.35 + 5.025) = -9.375, tax -(0.6525 + 0.75375) = -1.40625, incl -10.78125, due -R10.78
    expect(ret).toMatchObject({ ok: true, sale: { totalPriceE5: -937500n, totalTaxE5: -140625n, dueCents: -1078n } });
    if (!ret.ok) return;
    const lines = (await ownerPool().query("select sequence, quantity_milli, unit_price_e5 from sale_line where sale_id = $1 order by sequence", [ret.sale.saleId])).rows;
    expect(lines).toEqual([{ sequence: 1, quantity_milli: "-1000", unit_price_e5: "435000" }, { sequence: 2, quantity_milli: "-1500", unit_price_e5: "335000" }]);
    await refused(() => refund(sold.saleId, [{ productId: s.r5, quantityMilli: -501n }], 0n), "exceeds_original");
    expect(await refund(sold.saleId, [{ productId: s.r5, quantityMilli: -500n }], -193n)).toMatchObject({ ok: true, sale: { dueCents: -193n } });
  });

  test("the tax rate of the original sale is what a return refunds, even if the rate changes later", async () => {
    const v = await seedVenue();
    const mk = (over: Partial<CloseSaleInput>): CloseSaleInput => ({ venueId: v.venueId, registerId: v.registerId, staffUserId: v.staffId, idempotencyKey: randomUUID(), lines: [], tenders: [], ...over });
    const sold = await closeSale(mk({ lines: [{ productId: v.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: v.cash, amountCents: 4000n }] }), now);
    if (!sold.ok) throw new Error("setup failed");
    await ownerPool().query("update tax set rate_e5 = 30000 where tax_id = $1", [v.taxId]);
    const ret = await closeSale(mk({ returnFor: sold.sale.saleId, lines: [{ productId: v.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: v.cash, amountCents: -4000n }] }), now);
    expect(ret).toMatchObject({ ok: true, sale: { totalPriceE5: -3478000n, totalTaxE5: -521700n, dueCents: -4000n } });
    const fresh = await closeSale(mk({ lines: [{ productId: v.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: v.cash, amountCents: 4521n }] }), now);
    expect(fresh).toMatchObject({ ok: true, sale: { totalTaxE5: 1043400n, dueCents: 4521n } });
  });

  test("a return against a sale that is still open is refused", async () => {
    const open = (await ownerPool().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, created_at) values ($1, $2, $3, $4, 'SAVED', now()) returning sale_id", [s.venueId, s.registerId, s.staffId, randomUUID()])).rows[0].sale_id;
    await refused(() => refund(open, [{ productId: s.r40, quantityMilli: -1000n }], -4000n), "unknown_original_sale");
  });

  test("simultaneous duplicates of one return all succeed, and exactly one refunds", async () => {
    const sold = await sell([{ productId: s.r40, quantityMilli: 1000n }], 4000n);
    const input = base({ returnFor: sold.saleId, lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] });
    const before = await counts(s.venueId);
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map(() => closeSale(input, now)));
    expect(results.map((r) => (r.ok ? "ok" : r.fault))).toEqual(Array(6).fill("ok"));
    expect(results.filter((r) => r.ok && !r.sale.replayed).length).toBe(1);
    expect(results.every((r) => r.ok && r.sale.dueCents === -4000n && r.sale.changeCents === 0n)).toBe(true);
    const after = await counts(s.venueId);
    expect(after.sales).toBe(before.sales + 1);
    expect(after.payments).toBe(before.payments + 1);
  });

  test("a return key reused against a different original sale is refused", async () => {
    const a = await sell([{ productId: s.r40, quantityMilli: 1000n }], 4000n);
    const b = await sell([{ productId: s.r40, quantityMilli: 1000n }], 4000n);
    const key = randomUUID();
    const body = { idempotencyKey: key, lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] };
    expect(await closeSale(base({ ...body, returnFor: a.saleId }), now)).toMatchObject({ ok: true, sale: { dueCents: -4000n, replayed: false } });
    await refused(() => closeSale(base({ ...body, returnFor: b.saleId }), now), "idempotency_key_reused");
    expect(await closeSale(base({ ...body, returnFor: a.saleId.toUpperCase() }), now)).toMatchObject({ ok: true, sale: { replayed: true } });
  });

  test("two returns of the same sale at once cannot both succeed", async () => {
    const sold = await sell([{ productId: s.r40, quantityMilli: 1000n }], 4000n);
    const results = await Promise.all([1, 2, 3, 4].map(() => refund(sold.saleId, [{ productId: s.r40, quantityMilli: -1000n }], -4000n)));
    expect(results.filter((r) => r.ok).length).toBe(1);
    expect(results.filter((r) => !r.ok && r.fault === "exceeds_original").length).toBe(3);
  });
});

describe("idempotency and concurrency", () => {
  test("simultaneous duplicates all succeed, and exactly one posts", async () => {
    const input = base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] });
    const before = await counts(s.venueId);
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map(() => closeSale(input, now)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.sale.replayed).length).toBe(1);
    expect(new Set(results.map((r) => r.ok && r.sale.saleId)).size).toBe(1);
    const after = await counts(s.venueId);
    expect(after).toEqual({ sales: before.sales + 1, lines: before.lines + 1, payments: before.payments + 1, audits: before.audits + 1, sequence: String(BigInt(before.sequence) + 1n) });
  });

  test("a key reused for a different basket is refused and posts nothing", async () => {
    const key = randomUUID();
    const first = await closeSale(base({ idempotencyKey: key, lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }), now);
    expect(first.ok).toBe(true);
    const before = await counts(s.venueId);
    expect(await closeSale(base({ idempotencyKey: key, lines: [{ productId: s.r30, quantityMilli: 5000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 15002n }] }), now)).toEqual({ ok: false, fault: "idempotency_key_reused" });
    expect(await closeSale(base({ idempotencyKey: key, lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.card, amountCents: 4000n }] }), now)).toEqual({ ok: false, fault: "idempotency_key_reused" });
    for (const lines of [[{ productId: s.r30, quantityMilli: 1000n }], [{ productId: s.r40, quantityMilli: 1001n }], [{ productId: s.r40, quantityMilli: 1000n, unitDiscountE5: 1n }]]) {
      expect(await closeSale(base({ idempotencyKey: key, lines, tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }), now)).toEqual({ ok: false, fault: "idempotency_key_reused" });
    }
    expect(await counts(s.venueId)).toEqual(before);
  });

  test("every field that changes the outcome is part of the request: register, staff, note, tender amount, return", async () => {
    const reg2 = (await ownerPool().query("insert into register (venue_id, name) values ($1, $2) returning register_id", [s.venueId, `Second ${randomUUID()}`])).rows[0].register_id;
    const staff2 = (await ownerPool().query("insert into staff_user (venue_id, display_name, role) values ($1, $2, 'cashier') returning staff_user_id", [s.venueId, `Second ${randomUUID()}`])).rows[0].staff_user_id;
    const key = randomUUID();
    const first = base({ idempotencyKey: key, note: "table 4", lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 5000n }] });
    const posted = await closeSale(first, now);
    expect(posted).toMatchObject({ ok: true, sale: { changeCents: 1000n } });
    if (!posted.ok) return;
    const before = await counts(s.venueId);
    for (const change of [{ registerId: reg2 }, { staffUserId: staff2 }, { note: "table 5" }, { note: undefined }, { tenders: [{ paymentTypeId: s.cash, amountCents: 6000n }] }, { returnFor: posted.sale.saleId, lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] }] as Partial<CloseSaleInput>[]) {
      expect(await closeSale({ ...first, ...change }, now)).toEqual({ ok: false, fault: "idempotency_key_reused" });
    }
    expect(await closeSale({ ...first, registerId: first.registerId.toUpperCase(), lines: [{ productId: s.r40.toUpperCase(), quantityMilli: 1000n }] }, now)).toEqual({ ok: true, sale: { ...posted.sale, replayed: true } });
    expect(await counts(s.venueId)).toEqual(before);
  });

  test("with two cash types, change always goes to the first by name", async () => {
    const v = await seedVenue();
    const bar = (await ownerPool().query("insert into payment_type (venue_id, name, kind) values ($1, 'Bar Cash', 'cash') returning payment_type_id", [v.venueId])).rows[0].payment_type_id;
    await ownerPool().query("insert into payment_type (venue_id, name, kind) values ($1, 'Zed Cash', 'cash')", [v.venueId]);
    for (let i = 0; i < 3; i += 1) {
      const r = await closeSale({ venueId: v.venueId, registerId: v.registerId, staffUserId: v.staffId, idempotencyKey: randomUUID(), lines: [{ productId: v.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: v.card, amountCents: 5000n }] }, now);
      if (!r.ok) throw new Error("setup failed");
      const change = (await ownerPool().query("select payment_type_id from sale_payment where sale_id = $1 and amount_cents < 0", [r.sale.saleId])).rows;
      expect(change).toEqual([{ payment_type_id: bar }]);
    }
  });

  test("thirty sales at once get thirty consecutive invoice numbers", async () => {
    const v = await seedVenue();
    const results = await Promise.all(Array.from({ length: 30 }, () => closeSale({ venueId: v.venueId, registerId: v.registerId, staffUserId: v.staffId, idempotencyKey: randomUUID(), lines: [{ productId: v.r5, quantityMilli: 1000n }], tenders: [{ paymentTypeId: v.cash, amountCents: 500n }] }, now)));
    expect(results.every((r) => r.ok)).toBe(true);
    const numbers = results.map((r) => (r.ok ? Number(r.sale.invoiceNumber) : -1)).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  test("a failure after rows were written rolls everything back", async () => {
    const v = await seedVenue({ invoiceSequence: "9223372036854775807" });
    const before = await counts(v.venueId);
    await expect(closeSale({ venueId: v.venueId, registerId: v.registerId, staffUserId: v.staffId, idempotencyKey: randomUUID(), lines: [{ productId: v.r5, quantityMilli: 1000n }], tenders: [{ paymentTypeId: v.cash, amountCents: 500n }] }, now)).rejects.toMatchObject({ code: "22003" });
    expect(await counts(v.venueId)).toEqual(before);
    expect(before.sales).toBe(0);
  });
});

describe("staff and input checks", () => {
  test("staff from another venue, inactive staff and unknown staff are refused", async () => {
    const other = await seedVenue();
    const inactive = (await ownerPool().query("insert into staff_user (venue_id, display_name, role, active) values ($1, 'Left', 'cashier', false) returning staff_user_id", [s.venueId])).rows[0].staff_user_id;
    const before = await counts(s.venueId);
    const sale = { lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] };
    expect(await closeSale(base({ ...sale, staffUserId: other.staffId }), now)).toEqual({ ok: false, fault: "unknown_staff" });
    expect(await closeSale(base({ ...sale, staffUserId: randomUUID() }), now)).toEqual({ ok: false, fault: "unknown_staff" });
    expect(await closeSale(base({ ...sale, staffUserId: inactive }), now)).toEqual({ ok: false, fault: "inactive_staff" });
    expect(await counts(s.venueId)).toEqual(before);
  });

  test.each([
    ["product id", () => ({ lines: [{ productId: "not-a-uuid", quantityMilli: 1000n }] })],
    ["hostile product id", () => ({ lines: [{ productId: "'; drop table sale; --", quantityMilli: 1000n }] })],
    ["register id", () => ({ registerId: "1", lines: [{ productId: s.r40, quantityMilli: 1000n }] })],
    ["staff id", () => ({ staffUserId: "", lines: [{ productId: s.r40, quantityMilli: 1000n }] })],
    ["idempotency key", () => ({ idempotencyKey: "abc", lines: [{ productId: s.r40, quantityMilli: 1000n }] })],
    ["payment type id", () => ({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: "cash", amountCents: 4000n }] })],
    ["return id", () => ({ returnFor: "x", lines: [{ productId: s.r40, quantityMilli: -1000n }] })],
  ] as [string, () => Partial<CloseSaleInput>][])("a malformed %s is refused as invalid_id", async (_n, over) => {
    const before = await counts(s.venueId);
    expect(await closeSale(base(over()), now)).toEqual({ ok: false, fault: "invalid_id" });
    expect(await counts(s.venueId)).toEqual(before);
  });

  test.each([
    ["quantity", () => ({ lines: [{ productId: s.r40, quantityMilli: 10n ** 18n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] })],
    ["tender", () => ({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 10n ** 30n }] })],
    ["discount", () => ({ lines: [{ productId: s.r40, quantityMilli: 1000n, unitDiscountE5: 10n ** 20n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] })],
  ] as [string, () => Partial<CloseSaleInput>][])("an absurd %s is refused as out_of_range", async (_n, over) => {
    expect(await closeSale(base(over()), now)).toEqual({ ok: false, fault: "out_of_range" });
  });

  test("ids are accepted in upper case", async () => {
    const r = await closeSale(base({ registerId: s.registerId.toUpperCase(), staffUserId: s.staffId.toUpperCase(), lines: [{ productId: s.r40.toUpperCase(), quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash.toUpperCase(), amountCents: 4000n }] }), now);
    expect(r).toMatchObject({ ok: true, sale: { dueCents: 4000n } });
  });
});

describe("the database holds the line by itself", () => {
  const owner = () => ownerPool();
  const openSale = async (): Promise<string> =>
    (await owner().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, created_at) values ($1, $2, $3, $4, 'SAVED', now()) returning sale_id", [s.venueId, s.registerId, s.staffId, randomUUID()])).rows[0].sale_id;
  const addLine = (saleId: string) =>
    owner().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 1, $3, $4, 15000, 1000, 435000, 435000, 65250) returning sale_line_id", [s.venueId, saleId, s.r5, s.taxId]);
  let closedId: string;
  beforeAll(async () => {
    const r = await closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }), now);
    if (!r.ok) throw new Error("setup failed");
    closedId = r.sale.saleId;
  });

  test("the application login is not a superuser, owns nothing and cannot switch the rules off", async () => {
    await withTransaction(async (c) => {
      const who = (await c.query("select current_user, session_user, (select rolsuper from pg_roles where rolname = session_user) as super, (select count(*)::int from pg_tables where schemaname = 'public' and tableowner = session_user) as owned")).rows[0];
      expect(who.super).toBe(false);
      expect(who.owned).toBe(0);
      await c.query("reset role");
      expect((await c.query("select (select rolsuper from pg_roles where rolname = current_user) as super")).rows[0].super).toBe(false);
    });
    await expect(withTransaction((c) => c.query("alter table sale disable trigger all"))).rejects.toMatchObject({ code: "42501" });
    await expect(withTransaction((c) => c.query("set local session_replication_role = replica"))).rejects.toMatchObject({ code: "42501" });
    await expect(withTransaction((c) => c.query("truncate sale_line"))).rejects.toMatchObject({ code: "42501" });
  });

  test.each([
    ["create a venue", "insert into venue (name) values ('x')", () => []],
    ["create staff", "insert into staff_user (venue_id, display_name, role) values ($1, 'x', 'manager')", () => [s.venueId]],
    ["promote staff", "update staff_user set role = 'manager' where staff_user_id = $1", () => [s.staffId]],
    ["insert a sale already closed", "insert into sale (venue_id, register_id, staff_user_id, idempotency_key, request_hash, status, invoice_number, sale_date, created_at, due_cents) values ($1, $2, $3, gen_random_uuid(), '', 'CLOSED', 999999, now(), now(), 1)", () => [s.venueId, s.registerId, s.staffId]],
    ["wind the invoice sequence back", "update register set invoice_sequence = 0 where register_id = $1", () => [s.registerId]],
    ["jump the invoice sequence", "update register set invoice_sequence = invoice_sequence + 2 where register_id = $1", () => [s.registerId]],
    ["advance the invoice sequence without a sale", "update register set invoice_sequence = invoice_sequence + 1 where register_id = $1", () => [s.registerId]],
    ["create a register", "insert into register (venue_id, name, invoice_sequence) values ($1, 'x', 5000)", () => [s.venueId]],
    ["change a product price", "update product set price_excl_e5 = 1 where product_id = $1", () => [s.r40]],
    ["deactivate a product", "update product set active = false where product_id = $1", () => [s.r40]],
    ["create a product", "insert into product (venue_id, sku, name, tax_id, price_excl_e5) values ($1, 'Z', 'Z', $2, 1)", () => [s.venueId, s.taxId]],
    ["create a tax", "insert into tax (venue_id, name, rate_e5) values ($1, 'x', 0)", () => [s.venueId]],
    ["change a tax rate", "update tax set rate_e5 = 0 where tax_id = $1", () => [s.taxId]],
    ["create a payment type", "insert into payment_type (venue_id, name, kind) values ($1, 'x', 'cash')", () => [s.venueId]],
    ["rename a payment type", "update payment_type set name = 'x' where payment_type_id = $1", () => [s.cash]],
    ["choose an invoice number", "update sale set invoice_number = 7 where sale_id = $1", () => [closedId]],
    ["edit a sale note", "update sale set note = 'x' where sale_id = $1", () => [closedId]],
  ] as [string, string, () => unknown[]][])("the app login cannot %s", async (_n, sql, params) => {
    await expect(withTransaction((c) => c.query(sql, params()))).rejects.toMatchObject({ code: "42501" });
  });

  test("even the owner cannot insert a sale as closed, or move the sequence other than forward by one", async () => {
    await expect(owner().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, invoice_number, sale_date, created_at) values ($1, $2, $3, gen_random_uuid(), 'CLOSED', 999999, now(), now())", [s.venueId, s.registerId, s.staffId])).rejects.toMatchObject({ code: "42501" });
    await expect(owner().query("update register set invoice_sequence = 0 where register_id = $1", [s.registerId])).rejects.toMatchObject({ code: "42501" });
  });

  test("a line or payment cannot be moved into a closed sale", async () => {
    const open = await openSale();
    await addLine(open);
    await owner().query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, 500, now())", [s.venueId, open, s.cash]);
    await expect(owner().query("update sale_line set sale_id = $2 where sale_id = $1", [open, closedId])).rejects.toMatchObject({ code: "42501" });
    await expect(owner().query("update sale_payment set sale_id = $2 where sale_id = $1", [open, closedId])).rejects.toMatchObject({ code: "42501" });
    const n = (await owner().query("select (select count(*) from sale_line where sale_id = $1)::int as lines, (select count(*) from sale_payment where sale_id = $1)::int as pays", [closedId])).rows[0];
    expect(n).toEqual({ lines: 1, pays: 1 });
  });

  test("the application login cannot shadow the real tables with temporary ones", async () => {
    for (const sql of [
      "create temp table product (like public.product)",
      "create temp table sale_line (like public.sale_line)",
      "create temp table sale_payment (like public.sale_payment)",
      "create temp table register (like public.register)",
      "create temp view sale_payment as select * from public.sale_payment",
      "create function pg_temp.f() returns int language sql as 'select 1'",
    ]) {
      await expect(withTransaction((c) => c.query(sql))).rejects.toMatchObject({ code: "42501" });
    }
    const res = await owner().query(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and (p.proconfig is null or not exists (select from unnest(p.proconfig) c where c = 'search_path=pg_catalog, public, pg_temp'))`);
    expect(res.rows).toEqual([]);
  });

  test("even with temporary tables shadowing the catalogue, the rules read the real tables", async () => {
    // The owner can still create temporary objects; the functions must ignore them.
    const c = await owner().connect();
    try {
      await c.query("BEGIN");
      await c.query("create temp table product (like public.product)");
      await c.query("insert into product select * from public.product where product_id = $1", [s.r40]);
      await c.query("update product set price_excl_e5 = 1 where product_id = $1", [s.r40]);
      await c.query("create temp table sale_payment (like public.sale_payment)");
      const id = (await c.query("insert into public.sale (venue_id, register_id, staff_user_id, idempotency_key, status, created_at) values ($1, $2, $3, $4, 'SAVED', now()) returning sale_id", [s.venueId, s.registerId, s.staffId, randomUUID()])).rows[0].sale_id;
      await c.query("savepoint a");
      await expect(c.query("insert into public.sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 1, $3, $4, 15000, 1000, 1, 1, 0)", [s.venueId, id, s.r40, s.taxId])).rejects.toMatchObject({ code: "23514" });
      await c.query("rollback to savepoint a");
      await c.query("insert into public.sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 1, $3, $4, 15000, 1000, 3478000, 3478000, 521700)", [s.venueId, id, s.r40, s.taxId]);
      await c.query("insert into sale_payment (sale_payment_id, venue_id, sale_id, payment_type_id, amount_cents, paid_at) values (gen_random_uuid(), $1, $2, $3, 4000, now())", [s.venueId, id, s.cash]); // lands in the temporary table
      await c.query("savepoint b");
      await expect(c.query("update public.sale set status = 'CLOSED', sale_date = now(), total_price_e5 = 3478000, total_tax_e5 = 521700, due_cents = 4000 where sale_id = $1", [id])).rejects.toThrow(/payments do not equal/);
      await c.query("rollback to savepoint b");
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  test("the application login cannot call or attach the rule functions", async () => {
    for (const fn of ["sale_refuse_change_when_final", "sale_line_rules", "sale_child_refuse_when_final", "sale_must_start_saved", "register_sequence_forward_only", "refuse_unless_read_committed"]) {
      const has = (await withTransaction((c) => c.query("select has_function_privilege(current_user, $1, 'execute') as ok", [`public.${fn}()`]))).rows[0].ok;
      expect([fn, has]).toEqual([fn, false]);
    }
    expect((await withTransaction((c) => c.query("select has_database_privilege(current_user, current_database(), 'temporary') as t"))).rows[0].t).toBe(false);
  });

  test("sales cannot be written from a stale snapshot", async () => {
    const id = await openSale();
    for (const level of ["repeatable read", "serializable"]) {
      const c = await owner().connect();
      try {
        await c.query(`BEGIN ISOLATION LEVEL ${level}`);
        await expect(c.query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 1, $3, $4, 15000, 1000, 435000, 435000, 65250)", [s.venueId, id, s.r5, s.taxId])).rejects.toMatchObject({ code: "25001" });
        await c.query("ROLLBACK");
        await c.query(`BEGIN ISOLATION LEVEL ${level}`);
        await expect(c.query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, 500, now())", [s.venueId, id, s.cash])).rejects.toMatchObject({ code: "25001" });
        await c.query("ROLLBACK");
        await c.query(`BEGIN ISOLATION LEVEL ${level}`);
        await expect(c.query("update sale set status = 'VOIDED' where sale_id = $1", [id])).rejects.toMatchObject({ code: "25001" });
        await c.query("ROLLBACK");
        await c.query(`BEGIN ISOLATION LEVEL ${level}`);
        await expect(c.query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, created_at) values ($1, $2, $3, $4, 'SAVED', now())", [s.venueId, s.registerId, s.staffId, randomUUID()])).rejects.toMatchObject({ code: "25001" });
        await c.query("ROLLBACK");
      } finally {
        c.release();
      }
    }
    await withTransaction(async (c) => {
      await c.query("savepoint x");
      await expect(c.query("set transaction isolation level repeatable read")).rejects.toBeDefined();
    }).catch(() => undefined);
  });

  test("a voided return does not use up the original sale", async () => {
    const sold = await closeSale(base({ lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }), now);
    if (!sold.ok) throw new Error("setup failed");
    const orig = (await owner().query("select sale_line_id from sale_line where sale_id = $1", [sold.sale.saleId])).rows[0].sale_line_id;
    const abandoned = (await owner().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, return_for, created_at) values ($1, $2, $3, $4, 'SAVED', $5, now()) returning sale_id", [s.venueId, s.registerId, s.staffId, randomUUID(), sold.sale.saleId])).rows[0].sale_id;
    await owner().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5, return_of_line) values ($1, $2, 1, $3, $4, 15000, -1000, 3478000, -3478000, -521700, $5)", [s.venueId, abandoned, s.r40, s.taxId, orig]);
    const blocked = await closeSale(base({ returnFor: sold.sale.saleId, lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] }), now);
    expect(blocked).toEqual({ ok: false, fault: "exceeds_original" }); // an open return still reserves the quantity
    await owner().query("update sale set status = 'VOIDED' where sale_id = $1", [abandoned]);
    const ret = await closeSale(base({ returnFor: sold.sale.saleId, lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] }), now);
    expect(ret).toMatchObject({ ok: true, sale: { dueCents: -4000n } });
  });

  test.each(["sale", "sale_line", "sale_payment"])("%s cannot be truncated, even by the owner", async (table) => {
    await expect(owner().query(`truncate ${table} cascade`)).rejects.toMatchObject({ code: "42501" });
  });

  test("a sale cannot be closed with totals or payments that disagree, and the caller never picks the invoice number", async () => {
    const seq = async () => BigInt((await owner().query("select invoice_sequence from register where register_id = $1", [s.registerId])).rows[0].invoice_sequence);
    const close = (id: string, price: number, tax: number, due: number) =>
      owner().query("update sale set status = 'CLOSED', invoice_number = 123456789, sale_date = now(), total_price_e5 = $2, total_tax_e5 = $3, due_cents = $4 where sale_id = $1 returning invoice_number", [id, price, tax, due]);
    const empty = await openSale();
    await expect(close(empty, 0, 0, 0)).rejects.toThrow(/no lines/);
    const id = await openSale();
    await addLine(id); // 4.35 + 0.6525, due R5.00
    await expect(close(id, 435000, 65250, 500)).rejects.toThrow(/payments do not equal/);
    await owner().query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, 500, now())", [s.venueId, id, s.cash]);
    await expect(close(id, 435001, 65250, 500)).rejects.toThrow(/totals do not agree/);
    await expect(close(id, 435000, 0, 500)).rejects.toThrow(/totals do not agree/);
    await expect(close(id, 435000, 65250, 501)).rejects.toThrow(/totals do not agree/);
    await expect(owner().query("update sale set status = 'CLOSED', total_price_e5 = 435000, total_tax_e5 = 65250, due_cents = 500 where sale_id = $1", [id])).rejects.toThrow(/sale date/);
    expect((await owner().query("select status from sale where sale_id = $1", [id])).rows[0].status).toBe("SAVED");
    const before = await seq();
    const done = await close(id, 435000, 65250, 500);
    expect(BigInt(done.rows[0].invoice_number)).toBe(before + 1n);
    expect(await seq()).toBe(before + 1n);
  });

  test("an open sale cannot carry an invoice number, and its identity cannot change", async () => {
    const id = await openSale();
    const other = (await owner().query("insert into staff_user (venue_id, display_name, role) values ($1, $2, 'cashier') returning staff_user_id", [s.venueId, `Second ${randomUUID()}`])).rows[0].staff_user_id;
    const reg = (await owner().query("insert into register (venue_id, name) values ($1, $2) returning register_id", [s.venueId, `Reg ${randomUUID()}`])).rows[0].register_id;
    await expect(owner().query("update sale set invoice_number = 5 where sale_id = $1", [id])).rejects.toMatchObject({ code: "23514" });
    for (const [sql, param] of [
      ["update sale set staff_user_id = $2 where sale_id = $1", other],
      ["update sale set register_id = $2 where sale_id = $1", reg],
      ["update sale set idempotency_key = $2 where sale_id = $1", randomUUID()],
      ["update sale set request_hash = $2 where sale_id = $1", "x"],
      ["update sale set created_at = $2 where sale_id = $1", new Date(0)],
    ] as [string, unknown][]) {
      await expect(owner().query(sql, [id, param])).rejects.toMatchObject({ code: "42501" });
    }
  });

  test("a sale with payments cannot be voided; an empty one can, and then it is final", async () => {
    const paid = await openSale();
    await addLine(paid);
    await owner().query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, 500, now())", [s.venueId, paid, s.cash]);
    await expect(owner().query("update sale set status = 'VOIDED' where sale_id = $1", [paid])).rejects.toMatchObject({ code: "23514" });
    const unpaid = await openSale();
    await addLine(unpaid);
    await owner().query("update sale set status = 'VOIDED' where sale_id = $1", [unpaid]);
    await expect(owner().query("update sale set status = 'SAVED' where sale_id = $1", [unpaid])).rejects.toMatchObject({ code: "42501" });
    await expect(owner().query("delete from sale_line where sale_id = $1", [unpaid])).rejects.toMatchObject({ code: "42501" });
  });

  test("the database refuses lines that break the sale rules, whoever inserts them", async () => {
    const line = (saleId: string, v: { product?: string; tax?: string; rate?: number; qty?: number; unit?: number; disc?: number; price?: number; taxAmt?: number; of?: string | null }) =>
      owner().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, unit_discount_e5, price_e5, tax_e5, return_of_line) values ($1, $2, (select coalesce(max(sequence), 0) + 1 from sale_line where sale_id = $2), $3, $4, $5, $6, $7, $8, $9, $10, $11)",
        [s.venueId, saleId, v.product ?? s.r5, v.tax ?? s.taxId, v.rate ?? 15000, v.qty ?? 1000, v.unit ?? 435000, v.disc ?? 0, v.price ?? 435000, v.taxAmt ?? 65250, v.of ?? null]);
    const rule = { code: "23514" };
    const open = await openSale();
    await expect(line(open, { price: 435001 })).rejects.toMatchObject(rule);
    await expect(line(open, { taxAmt: 65249 })).rejects.toMatchObject(rule);
    await expect(line(open, { unit: 1, price: 1, taxAmt: 0 })).rejects.toMatchObject(rule);
    await expect(line(open, { unit: 335000, disc: 99999, price: 335000, taxAmt: 50250 })).rejects.toMatchObject(rule);
    await expect(line(open, { rate: 0, taxAmt: 0 })).rejects.toMatchObject(rule);
    await expect(line(open, { tax: s.noTaxId, rate: 0, taxAmt: 0 })).rejects.toMatchObject(rule);
    await expect(line(open, { qty: -1000, price: -435000, taxAmt: -65250 })).rejects.toMatchObject(rule);
    await expect(line(open, { qty: 2000 })).rejects.toMatchObject(rule);
    await line(open, { unit: 335000, disc: 100000, price: 335000, taxAmt: 50250 }); // a correct discounted line is accepted
    await line(open, { qty: 2500, price: 1087500, taxAmt: 163125 }); // 2.5 x 4.35

    const sold = await closeSale(base({ lines: [{ productId: s.r5, quantityMilli: 2000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 1001n }] }), now);
    const otherSale = await closeSale(base({ lines: [{ productId: s.r5, quantityMilli: 2000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 1001n }] }), now);
    if (!sold.ok || !otherSale.ok) throw new Error("setup failed");
    const lineOf = async (id: string): Promise<string> => (await owner().query("select sale_line_id from sale_line where sale_id = $1", [id])).rows[0].sale_line_id;
    const ret = (await owner().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, return_for, created_at) values ($1, $2, $3, $4, 'SAVED', $5, now()) returning sale_id", [s.venueId, s.registerId, s.staffId, randomUUID(), sold.sale.saleId])).rows[0].sale_id;
    const origLine = await lineOf(sold.sale.saleId);
    await expect(line(ret, { qty: 1000, of: origLine })).rejects.toMatchObject(rule);
    await expect(line(ret, { qty: -1000, price: -435000, taxAmt: -65250 })).rejects.toMatchObject(rule);
    await expect(line(ret, { qty: -1000, price: -435000, taxAmt: -65250, of: await lineOf(otherSale.sale.saleId) })).rejects.toMatchObject(rule);
    await expect(line(ret, { qty: -1000, unit: 335000, disc: 100000, price: -335000, taxAmt: -50250, of: origLine })).rejects.toMatchObject(rule);
    await expect(line(ret, { qty: -1000, price: -900000000000, taxAmt: -65250, of: origLine })).rejects.toMatchObject(rule);
    await expect(line(ret, { qty: -2001, price: -870435, taxAmt: -130565, of: origLine })).rejects.toMatchObject(rule);
    await line(ret, { qty: -1500, price: -652500, taxAmt: -97875, of: origLine });
    await expect(line(ret, { qty: -501, price: -217935, taxAmt: -32690, of: origLine })).rejects.toMatchObject(rule);
    await line(ret, { qty: -500, price: -217500, taxAmt: -32625, of: origLine });

    await expect(owner().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, return_for, created_at) values ($1, $2, $3, $4, 'SAVED', $5, now())", [s.venueId, s.registerId, s.staffId, randomUUID(), open])).rejects.toMatchObject(rule);
    await expect(owner().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, return_for, created_at) values ($1, $2, $3, $4, 'SAVED', $5, now())", [s.venueId, s.registerId, s.staffId, randomUUID(), ret])).rejects.toMatchObject(rule);
  });

  test("the database rounds exactly as the code does", async () => {
    const { divRound } = await import("../src/modules/sale/calc");
    const cases: [bigint, bigint][] = [];
    for (const d of [1000n, 100000n, 3n]) for (const n of [0n, 1n, -1n, 499n, 500n, 501n, -499n, -500n, -501n, 1500n, -1500n, 150017500n, -79994000n, 49999n, 50000n, 50001n, -50000n, 999999999999999999n, -999999999999999999n]) cases.push([n, d]);
    for (const [n, d] of cases) {
      const row = (await owner().query("select div_round($1::numeric, $2::bigint) as v", [String(n), String(d)])).rows[0];
      expect([n, d, BigInt(row.v)]).toEqual([n, d, divRound(n, d)]);
    }
  });

  test("every reference between venue tables carries venue_id", async () => {
    const res = await owner().query(
      `with fks as (
         select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent,
                (select array_agg(a.attname::text order by a.attname) from unnest(c.conkey) k join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k) as cols
           from pg_constraint c join pg_namespace n on n.oid = c.connamespace
          where c.contype = 'f' and n.nspname = 'public')
       select s.child, s.parent, s.cols[1] as col from fks s
        where array_length(s.cols, 1) = 1 and s.parent <> 'venue'
          and not exists (select from fks m where m.child = s.child and m.parent = s.parent and m.cols @> array['venue_id', s.cols[1]] and array_length(m.cols, 1) = 2)`);
    expect(res.rows).toEqual([]);
    const composite = await owner().query("select count(*)::int as n from pg_constraint c join pg_namespace n on n.oid = c.connamespace where c.contype = 'f' and n.nspname = 'public' and array_length(c.conkey, 1) = 2");
    expect(composite.rows[0].n).toBe(12);
  });

  test("rows cannot point across venues", async () => {
    const other = await seedVenue();
    const fk = { code: expect.stringMatching(/^(23503|23514)$/) };
    await expect(owner().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, created_at) values ($1, $2, $3, gen_random_uuid(), 'SAVED', now())", [s.venueId, other.registerId, s.staffId])).rejects.toMatchObject(fk);
    await expect(owner().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, created_at) values ($1, $2, $3, gen_random_uuid(), 'SAVED', now())", [s.venueId, s.registerId, other.staffId])).rejects.toMatchObject(fk);
    const open = await openSale();
    await expect(owner().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 1, $3, $4, 15000, 1000, 435000, 435000, 65250)", [s.venueId, open, other.r5, s.taxId])).rejects.toMatchObject(fk);
    await expect(owner().query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 1, $3, $4, 15000, 1000, 435000, 435000, 65250)", [other.venueId, open, other.r5, other.taxId])).rejects.toMatchObject(fk);
    await expect(owner().query("insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, 100, now())", [s.venueId, open, other.cash])).rejects.toMatchObject(fk);
    await expect(owner().query("insert into product (venue_id, sku, name, tax_id, price_excl_e5) values ($1, 'X', 'X', $2, 1)", [s.venueId, other.taxId])).rejects.toMatchObject(fk);
    await expect(owner().query("insert into audit_event (venue_id, actor_id, action, occurred_at) values ($1, $2, 'x', now())", [s.venueId, other.staffId])).rejects.toMatchObject(fk);
  });
});
