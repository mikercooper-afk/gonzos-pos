// main: closes a sale or a return. Validates everything first, then writes the
// sale, its lines, its payments and the audit event in one transaction. A
// refusal writes nothing. Repeating a request with the same idempotency key
// posts nothing new; reusing a key for a different request is refused.
import { createHash } from "node:crypto";
import type pg from "pg";
import { withTransaction } from "../../lib/db";
import { appendAudit } from "../audit/audit";
import { lineTotals, saleTotals, settle, type LineInput } from "./calc";

export type CloseSaleInput = {
  venueId: string;
  registerId: string;
  staffUserId: string;
  idempotencyKey: string;
  /** For a return, quantities are negative and the price comes from the original sale. */
  lines: { productId: string; quantityMilli: bigint; unitDiscountE5?: bigint }[];
  tenders: { paymentTypeId: string; amountCents: bigint }[];
  returnFor?: string;
  note?: string;
};

export type SaleFault =
  | "no_lines" | "zero_quantity" | "invalid_id" | "out_of_range"
  | "return_needs_original" | "return_line_not_negative" | "unknown_original_sale" | "not_on_original" | "exceeds_original"
  | "unknown_staff" | "inactive_staff" | "unknown_register"
  | "unknown_product" | "inactive_product" | "invalid_discount"
  | "unknown_payment_type" | "inactive_payment_type" | "invalid_tender" | "underpaid" | "no_cash_type_for_change"
  | "idempotency_key_reused";

export type ClosedSale = {
  saleId: string;
  invoiceNumber: bigint;
  totalPriceE5: bigint;
  totalTaxE5: bigint;
  dueCents: bigint;
  changeCents: bigint;
  replayed: boolean;
};

export type CloseSaleResult = { ok: true; sale: ClosedSale } | { ok: false; fault: SaleFault };

type ComputedLine = LineInput & { productId: string; taxId: string; unitDiscountE5: bigint; returnOfLine: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMIT = 1_000_000_000_000n; // far above any real quantity or amount, far below bigint
const within = (n: bigint): boolean => n >= -LIMIT && n <= LIMIT;

function requestHash(input: CloseSaleInput): string {
  const canonical = JSON.stringify({
    register: input.registerId.toLowerCase(), staff: input.staffUserId.toLowerCase(),
    returnFor: input.returnFor?.toLowerCase() ?? null, note: input.note ?? "",
    lines: input.lines.map((l) => [l.productId.toLowerCase(), String(l.quantityMilli), String(l.unitDiscountE5 ?? 0n)]),
    tenders: input.tenders.map((t) => [t.paymentTypeId.toLowerCase(), String(t.amountCents)]),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

async function replay(client: pg.PoolClient, input: CloseSaleInput, hash: string): Promise<CloseSaleResult | null> {
  const prior = await client.query(
    "select sale_id, request_hash, status, invoice_number, total_price_e5, total_tax_e5, due_cents from sale where venue_id = $1 and idempotency_key = $2",
    [input.venueId, input.idempotencyKey],
  );
  const r = prior.rows[0];
  if (!r) return null;
  if (r.request_hash !== hash || r.status !== "CLOSED") return { ok: false, fault: "idempotency_key_reused" };
  const due = BigInt(r.due_cents);
  const change = await client.query(
    "select coalesce(-sum(amount_cents) filter (where amount_cents < 0), 0) as change from sale_payment where sale_id = $1",
    [r.sale_id],
  );
  return {
    ok: true,
    sale: {
      saleId: r.sale_id, invoiceNumber: BigInt(r.invoice_number), totalPriceE5: BigInt(r.total_price_e5),
      totalTaxE5: BigInt(r.total_tax_e5), dueCents: due, changeCents: due >= 0n ? BigInt(change.rows[0].change) : 0n, replayed: true,
    },
  };
}

export async function closeSale(input: CloseSaleInput, now: Date): Promise<CloseSaleResult> {
  if (input.lines.length === 0) return { ok: false, fault: "no_lines" };
  const ids = [input.venueId, input.registerId, input.staffUserId, input.idempotencyKey, ...input.lines.map((l) => l.productId), ...input.tenders.map((t) => t.paymentTypeId)];
  if (input.returnFor !== undefined) ids.push(input.returnFor);
  if (ids.some((id) => !UUID.test(id))) return { ok: false, fault: "invalid_id" };
  if (input.lines.some((l) => l.quantityMilli === 0n)) return { ok: false, fault: "zero_quantity" };
  if (input.lines.some((l) => !within(l.quantityMilli) || !within(l.unitDiscountE5 ?? 0n)) || input.tenders.some((t) => !within(t.amountCents))) {
    return { ok: false, fault: "out_of_range" };
  }
  const isReturn = input.returnFor !== undefined;
  if (isReturn && input.lines.some((l) => l.quantityMilli > 0n)) return { ok: false, fault: "return_line_not_negative" };
  if (!isReturn && input.lines.some((l) => l.quantityMilli < 0n)) return { ok: false, fault: "return_needs_original" };
  const hash = requestHash(input);

  return withTransaction<CloseSaleResult>(async (client) => {
    const earlier = await replay(client, input, hash);
    if (earlier) return earlier;

    const staff = await client.query("select active from staff_user where staff_user_id = $1 and venue_id = $2", [input.staffUserId, input.venueId]);
    if (!staff.rows[0]) return { ok: false, fault: "unknown_staff" };
    if (!staff.rows[0].active) return { ok: false, fault: "inactive_staff" };

    const register = await client.query("select 1 from register where register_id = $1 and venue_id = $2", [input.registerId, input.venueId]);
    if (register.rowCount === 0) return { ok: false, fault: "unknown_register" };

    const computed: ComputedLine[] = [];
    if (isReturn) {
      // Lock the original so two returns of the same sale cannot both pass the quantity check.
      const original = await client.query(
        "select 1 from sale where sale_id = $1 and venue_id = $2 and status = 'CLOSED' and return_for is null for update",
        [input.returnFor, input.venueId],
      );
      if (original.rowCount === 0) return { ok: false, fault: "unknown_original_sale" };
      // A duplicate of this request may have committed while we waited for the lock.
      const committedMeanwhile = await replay(client, input, hash);
      if (committedMeanwhile) return committedMeanwhile;
      const sold = await client.query(
        `select l.sale_line_id, l.product_id, l.tax_id, l.quantity_milli, l.unit_price_e5, l.unit_discount_e5, l.tax_rate_e5 as rate_e5,
                coalesce((select -sum(r.quantity_milli) from sale_line r join sale rs on rs.sale_id = r.sale_id where r.return_of_line = l.sale_line_id and rs.status <> 'VOIDED'), 0) as returned
           from sale_line l
          where l.sale_id = $1 order by l.sequence`,
        [input.returnFor],
      );
      const remaining = new Map<string, bigint>(sold.rows.map((l) => [l.sale_line_id as string, BigInt(l.quantity_milli) - BigInt(l.returned)]));
      for (const line of input.lines) {
        if ((line.unitDiscountE5 ?? 0n) !== 0n) return { ok: false, fault: "invalid_discount" };
        const candidates = sold.rows.filter((l) => l.product_id === line.productId.toLowerCase());
        if (candidates.length === 0) return { ok: false, fault: "not_on_original" };
        let want = -line.quantityMilli;
        for (const o of candidates) {
          const left = remaining.get(o.sale_line_id) ?? 0n;
          if (want === 0n || left <= 0n) continue;
          const take = left < want ? left : want;
          remaining.set(o.sale_line_id, left - take);
          want -= take;
          computed.push({
            productId: o.product_id, taxId: o.tax_id, unitDiscountE5: BigInt(o.unit_discount_e5), returnOfLine: o.sale_line_id,
            unitPriceE5: BigInt(o.unit_price_e5), quantityMilli: -take, taxRateE5: BigInt(o.rate_e5),
          });
        }
        if (want > 0n) return { ok: false, fault: "exceeds_original" };
      }
    } else {
      const products = await client.query(
        "select p.product_id, p.active, p.price_excl_e5, p.tax_id, t.rate_e5 from product p join tax t on t.tax_id = p.tax_id where p.venue_id = $1 and p.product_id = any($2::uuid[])",
        [input.venueId, input.lines.map((l) => l.productId)],
      );
      const byId = new Map(products.rows.map((p) => [p.product_id as string, p]));
      for (const line of input.lines) {
        const p = byId.get(line.productId.toLowerCase());
        if (!p) return { ok: false, fault: "unknown_product" };
        if (!p.active) return { ok: false, fault: "inactive_product" };
        const discount = line.unitDiscountE5 ?? 0n;
        const price = BigInt(p.price_excl_e5);
        if (discount < 0n || discount > price) return { ok: false, fault: "invalid_discount" };
        computed.push({
          productId: p.product_id, taxId: p.tax_id, unitDiscountE5: discount, returnOfLine: null,
          unitPriceE5: price - discount, quantityMilli: line.quantityMilli, taxRateE5: BigInt(p.rate_e5),
        });
      }
    }
    const totals = saleTotals(computed);

    const types = await client.query("select payment_type_id, kind, active from payment_type where venue_id = $1 order by name, payment_type_id", [input.venueId]);
    const typeById = new Map(types.rows.map((t) => [t.payment_type_id as string, t]));
    for (const t of input.tenders) {
      const type = typeById.get(t.paymentTypeId.toLowerCase());
      if (!type) return { ok: false, fault: "unknown_payment_type" };
      if (!type.active) return { ok: false, fault: "inactive_payment_type" };
    }
    const cash = types.rows.find((t) => t.kind === "cash" && t.active);
    const CHANGE = "\u0000change";
    const settled = settle(totals.dueCents, input.tenders.map((t) => ({ paymentType: t.paymentTypeId.toLowerCase(), amountCents: t.amountCents })), CHANGE);
    if (!settled.ok) return { ok: false, fault: settled.fault };
    if (settled.changeCents !== 0n && !cash) return { ok: false, fault: "no_cash_type_for_change" };

    // Everything is valid. From here on, only writes.
    const inserted = await client.query(
      `insert into sale (venue_id, register_id, staff_user_id, idempotency_key, request_hash, status, return_for, note, created_at)
       values ($1, $2, $3, $4, $5, 'SAVED', $6, $7, $8)
       on conflict (venue_id, idempotency_key) do nothing returning sale_id`,
      [input.venueId, input.registerId, input.staffUserId, input.idempotencyKey, hash, input.returnFor ?? null, input.note ?? "", now],
    );
    if (!inserted.rows[0]) {
      // Another request with this key committed while we were validating.
      const other = await replay(client, input, hash);
      if (other) return other;
      throw new Error("idempotency conflict without a stored sale");
    }
    const saleId: string = inserted.rows[0].sale_id;

    let sequence = 0;
    for (const line of computed) {
      sequence += 1;
      const t = lineTotals(line);
      await client.query(
        "insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, quantity_milli, unit_price_e5, unit_discount_e5, price_e5, tax_e5, return_of_line, tax_rate_e5) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
        [input.venueId, saleId, sequence, line.productId, line.taxId, String(line.quantityMilli), String(line.unitPriceE5), String(line.unitDiscountE5), String(t.priceE5), String(t.taxE5), line.returnOfLine, String(line.taxRateE5)],
      );
    }
    for (const p of settled.payments) {
      const typeId = p.paymentType === CHANGE ? (cash!.payment_type_id as string) : p.paymentType;
      await client.query(
        "insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, $4, $5)",
        [input.venueId, saleId, typeId, String(p.amountCents), now],
      );
    }

    // The database checks the totals against the lines and payments and assigns the next invoice number.
    const closed = await client.query(
      "update sale set status = 'CLOSED', sale_date = $2, total_price_e5 = $3, total_tax_e5 = $4, due_cents = $5 where sale_id = $1 returning invoice_number",
      [saleId, now, String(totals.priceE5), String(totals.taxE5), String(totals.dueCents)],
    );
    const invoiceNumber = BigInt(closed.rows[0].invoice_number);
    await appendAudit(client, {
      venueId: input.venueId, actorId: input.staffUserId, action: isReturn ? "sale.returned" : "sale.closed",
      detail: { lines: computed.length, payments: settled.payments.length, due_cents: Number(totals.dueCents), invoice_number: Number(invoiceNumber) },
      occurredAt: now,
    });

    return {
      ok: true,
      sale: { saleId, invoiceNumber, totalPriceE5: totals.priceE5, totalTaxE5: totals.taxE5, dueCents: totals.dueCents, changeCents: settled.changeCents, replayed: false },
    };
  });
}
