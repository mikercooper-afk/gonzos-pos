// Fixtures are amounts observed in Lightspeed on gonzosbar between 5 and 8
// December 2026 (docs/reference/2026-12-08-sale-arithmetic.md). Amounts only.
import { describe, expect, test } from "vitest";
import { divRound, exclFromInclCents, lineTotals, saleTotals, settle } from "../../src/modules/sale/calc";

const VAT = 15000n;
const e5 = (rand: string): bigint => {
  const neg = rand.startsWith("-");
  const [w = "0", f = ""] = rand.replace("-", "").split(".");
  const v = BigInt(w) * 100_000n + BigInt(f.padEnd(5, "0"));
  return neg ? -v : v;
};
const qty = (n: string): bigint => {
  const neg = n.startsWith("-");
  const [w = "0", f = ""] = n.replace("-", "").split(".");
  const v = BigInt(w) * 1000n + BigInt(f.padEnd(3, "0"));
  return neg ? -v : v;
};

describe("shelf price to stored ex-VAT price", () => {
  test.each([["5.00", "4.35"], ["20.00", "17.39"], ["25.00", "21.74"], ["30.00", "26.09"], ["35.00", "30.43"], ["40.00", "34.78"]])(
    "R%s incl is stored as %s excl", (incl, excl) => {
      expect(exclFromInclCents(BigInt(Math.round(Number(incl) * 100)), VAT)).toBe(e5(excl));
    });
  test("a no-tax product keeps its price", () => { expect(exclFromInclCents(1500n, 0n)).toBe(e5("15.00")); });
});

describe("line totals match Lightspeed", () => {
  test.each([
    ["17.39", "2", "34.78", "5.217"],
    ["4.35", "1", "4.35", "0.6525"],
    ["26.09", "5", "130.45", "19.5675"],
    ["21.74", "5", "108.7", "16.305"],
    ["30.43", "2", "60.86", "9.129"],
    ["28.69305", "1", "28.69305", "4.30396"],
    ["0", "2", "0", "0"],
    ["34.78", "-2", "-69.56", "-10.434"],
    ["4.35", "327.837", "1426.09095", "213.91364"],
  ])("%s x %s gives price %s and tax %s", (unit, q, price, tax) => {
    expect(lineTotals({ unitPriceE5: e5(unit), quantityMilli: qty(q), taxRateE5: VAT })).toEqual({ priceE5: e5(price), taxE5: e5(tax) });
  });
});

describe("line price rounding beyond what Lightspeed data has shown", () => {
  // Assumption, not yet observed in Lightspeed: a line price that needs more
  // than five decimals is rounded half away from zero (ASSUMPTIONS.md).
  test("half a unit of a five-decimal price rounds up at the fifth decimal", () => {
    expect(lineTotals({ unitPriceE5: e5("28.69305"), quantityMilli: qty("0.5"), taxRateE5: VAT }).priceE5).toBe(e5("14.34653"));
    expect(lineTotals({ unitPriceE5: e5("28.69305"), quantityMilli: qty("-0.5"), taxRateE5: VAT }).priceE5).toBe(e5("-14.34653"));
  });
});

describe("amount due is the sale total rounded to cents", () => {
  test.each([
    [[["34.78", "1"]], "39.997", 4000n],
    [[["4.35", "1"]], "5.0025", 500n],
    [[["26.09", "5"]], "150.0175", 15002n],
    [[["34.78", "-2"]], "-79.994", -7999n],
    [[["34.78", "-4"]], "-159.988", -15999n],
  ] as const)("lines %j: incl %s, due %i cents", (lines, incl, due) => {
    const totals = saleTotals(lines.map(([u, q]) => ({ unitPriceE5: e5(u), quantityMilli: qty(q), taxRateE5: VAT })));
    expect(totals.inclE5).toBe(e5(incl));
    expect(totals.dueCents).toBe(due);
    expect(totals.priceE5 + totals.taxE5).toBe(totals.inclE5);
  });
  test("an empty sale is nil", () => { expect(saleTotals([])).toEqual({ priceE5: 0n, taxE5: 0n, inclE5: 0n, dueCents: 0n }); });
  test("lines with different tax rates are taxed separately", () => {
    const t = saleTotals([{ unitPriceE5: e5("17.39"), quantityMilli: 1000n, taxRateE5: VAT }, { unitPriceE5: e5("10.00"), quantityMilli: 1000n, taxRateE5: 0n }]);
    expect(t).toEqual({ priceE5: e5("27.39"), taxE5: e5("2.6085"), inclE5: e5("29.9985"), dueCents: 3000n });
  });
});

describe("divRound", () => {
  test("rounds half away from zero", () => {
    expect([divRound(5n, 10n), divRound(-5n, 10n), divRound(4n, 10n), divRound(-4n, 10n), divRound(15n, 10n)]).toEqual([1n, -1n, 0n, 0n, 2n]);
  });
  test("refuses a non-positive divisor", () => { expect(() => divRound(1n, 0n)).toThrow(RangeError); });
});

describe("settling, with change as a negative Cash payment", () => {
  test("exact payment", () => {
    expect(settle(4000n, [{ paymentType: "Cash", amountCents: 4000n }])).toEqual({ ok: true, payments: [{ paymentType: "Cash", amountCents: 4000n }], changeCents: 0n });
  });
  test.each([
    [4000n, "Credit Card", 6500n, -2500n],
    [500n, "Credit Card", 30500n, -30000n],
    [17999n, "Credit Card", 18000n, -1n],
    [4000n, "Cash", 5000n, -1000n],
  ])("due %i, %s tendered %i, change line %i", (due, type, tendered, changeLine) => {
    const r = settle(due, [{ paymentType: type, amountCents: tendered }]);
    expect(r).toEqual({ ok: true, payments: [{ paymentType: type, amountCents: tendered }, { paymentType: "Cash", amountCents: changeLine }], changeCents: -changeLine });
    if (r.ok) expect(r.payments.reduce((s, p) => s + p.amountCents, 0n)).toBe(due);
  });
  test("split tender that adds up", () => {
    const r = settle(10000n, [{ paymentType: "Cash", amountCents: 4000n }, { paymentType: "yoco", amountCents: 6000n }]);
    expect(r.ok && r.changeCents).toBe(0n);
  });
  test("short payment is refused with the shortfall", () => {
    expect(settle(4000n, [{ paymentType: "Cash", amountCents: 3999n }])).toEqual({ ok: false, fault: "underpaid", shortCents: 1n });
    expect(settle(4000n, [])).toEqual({ ok: false, fault: "underpaid", shortCents: 4000n });
  });
  test("a refund is paid out as a negative tender", () => {
    expect(settle(-7999n, [{ paymentType: "Cash", amountCents: -7999n }])).toEqual({ ok: true, payments: [{ paymentType: "Cash", amountCents: -7999n }], changeCents: 0n });
    expect(settle(-7999n, [{ paymentType: "Cash", amountCents: -5000n }])).toEqual({ ok: false, fault: "underpaid", shortCents: -2999n });
  });
  test.each([
    ["zero amount", 4000n, [{ paymentType: "Cash", amountCents: 0n }]],
    ["blank type", 4000n, [{ paymentType: " ", amountCents: 4000n }]],
    ["negative tender on a sale", 4000n, [{ paymentType: "Cash", amountCents: -4000n }]],
    ["positive tender on a refund", -4000n, [{ paymentType: "Cash", amountCents: 4000n }]],
    ["refunding more than is owed", -4000n, [{ paymentType: "Cash", amountCents: -5000n }]],
  ])("%s is refused", (_n, due, tenders) => { expect(settle(due, tenders)).toEqual({ ok: false, fault: "invalid_tender" }); });
  test("a nil sale needs no tender", () => { expect(settle(0n, [])).toEqual({ ok: true, payments: [], changeCents: 0n }); });
});
