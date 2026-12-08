// logic: sale arithmetic, matching Lightspeed Retail (X-Series) as observed on
// gonzosbar (docs/reference/2026-12-08-sale-arithmetic.md). Integers only.
//
// Units: E5 = rand x 100 000 (five decimals, as Lightspeed holds ex-VAT prices
// and tax). Milli = quantity x 1 000. Cents = rand x 100, used only for what
// the customer pays.

export type LineInput = {
  /** Ex-VAT unit price after any discount or promotion, in E5. */
  unitPriceE5: bigint;
  /** Quantity in thousandths. Negative for a return. */
  quantityMilli: bigint;
  /** Tax rate in E5: 15% is 15000n, no tax is 0n. */
  taxRateE5: bigint;
};

export type LineTotals = { priceE5: bigint; taxE5: bigint };
export type SaleTotals = { priceE5: bigint; taxE5: bigint; inclE5: bigint; dueCents: bigint };

export type Tender = { paymentType: string; amountCents: bigint };
export type SettleResult =
  | { ok: true; payments: Tender[]; changeCents: bigint }
  /** shortCents is what is still to settle: positive on a sale, negative on a refund. */
  | { ok: false; fault: "underpaid"; shortCents: bigint }
  | { ok: false; fault: "invalid_tender" };

/** Divides and rounds half away from zero. */
export function divRound(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("divisor must be positive");
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const q = (abs * 2n + d) / (d * 2n);
  return neg ? -q : q;
}

/** The ex-VAT price Lightspeed stores for a shelf price: incl / (1 + rate), rounded to cents. */
export function exclFromInclCents(inclCents: bigint, taxRateE5: bigint): bigint {
  const exclCents = divRound(inclCents * 100_000n, 100_000n + taxRateE5);
  return exclCents * 1000n;
}

export function lineTotals(line: LineInput): LineTotals {
  const priceE5 = divRound(line.unitPriceE5 * line.quantityMilli, 1000n);
  const taxE5 = divRound(priceE5 * line.taxRateE5, 100_000n);
  return { priceE5, taxE5 };
}

export function saleTotals(lines: readonly LineInput[]): SaleTotals {
  let priceE5 = 0n;
  let taxE5 = 0n;
  for (const line of lines) {
    const t = lineTotals(line);
    priceE5 += t.priceE5;
    taxE5 += t.taxE5;
  }
  const inclE5 = priceE5 + taxE5;
  return { priceE5, taxE5, inclE5, dueCents: divRound(inclE5, 1000n) };
}

/**
 * Applies tenders to the amount due. Any overpayment is given back as a
 * negative Cash payment, which is how Lightspeed records change and cash back.
 * A refund (negative due) is settled by negative tenders the same way.
 */
export function settle(dueCents: bigint, tenders: readonly Tender[], cashName = "Cash"): SettleResult {
  const refund = dueCents < 0n;
  for (const t of tenders) {
    if (t.paymentType.trim() === "" || t.amountCents === 0n) return { ok: false, fault: "invalid_tender" };
    if (refund ? t.amountCents > 0n : t.amountCents < 0n) return { ok: false, fault: "invalid_tender" };
  }
  const tendered = tenders.reduce((sum, t) => sum + t.amountCents, 0n);
  const over = tendered - dueCents;
  if (refund ? over < 0n : over > 0n) {
    if (refund) return { ok: false, fault: "invalid_tender" };
    return { ok: true, payments: [...tenders, { paymentType: cashName, amountCents: -over }], changeCents: over };
  }
  if (over !== 0n) return { ok: false, fault: "underpaid", shortCents: -over };
  return { ok: true, payments: [...tenders], changeCents: 0n };
}
