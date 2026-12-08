// main: closes a sale. Validates everything first, then writes the sale, its
// lines, its payments and the audit event in one transaction. A refusal writes
// nothing. Repeating a request with the same idempotency key posts nothing new.
import { withTransaction } from "../../lib/db";
import { appendAudit } from "../audit/audit";
import { lineTotals, saleTotals, settle, type LineInput } from "./calc";

export type CloseSaleInput = {
  venueId: string;
  registerId: string;
  staffUserId: string;
  idempotencyKey: string;
  lines: { productId: string; quantityMilli: bigint; unitDiscountE5?: bigint }[];
  tenders: { paymentTypeId: string; amountCents: bigint }[];
  returnFor?: string;
  note?: string;
};

export type SaleFault =
  | "no_lines" | "zero_quantity" | "unknown_product" | "inactive_product" | "invalid_discount"
  | "unknown_register" | "unknown_payment_type" | "inactive_payment_type" | "invalid_tender"
  | "underpaid" | "no_cash_type_for_change" | "unknown_original_sale";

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

export async function closeSale(input: CloseSaleInput, now: Date): Promise<CloseSaleResult> {
  if (input.lines.length === 0) return { ok: false, fault: "no_lines" };
  if (input.lines.some((l) => l.quantityMilli === 0n)) return { ok: false, fault: "zero_quantity" };

  return withTransaction<CloseSaleResult>(async (client) => {
    const prior = await client.query(
      "select sale_id, invoice_number, total_price_e5, total_tax_e5, due_cents from sale where venue_id = $1 and idempotency_key = $2",
      [input.venueId, input.idempotencyKey],
    );
    if (prior.rows[0]) {
      const r = prior.rows[0];
      const change = await client.query(
        "select coalesce(-sum(amount_cents) filter (where amount_cents < 0), 0) as change from sale_payment where sale_id = $1",
        [r.sale_id],
      );
      return {
        ok: true,
        sale: {
          saleId: r.sale_id, invoiceNumber: BigInt(r.invoice_number), totalPriceE5: BigInt(r.total_price_e5),
          totalTaxE5: BigInt(r.total_tax_e5), dueCents: BigInt(r.due_cents),
          changeCents: BigInt(r.due_cents) >= 0n ? BigInt(change.rows[0].change) : 0n, replayed: true,
        },
      };
    }

    const register = await client.query("select 1 from register where register_id = $1 and venue_id = $2", [input.registerId, input.venueId]);
    if (register.rowCount === 0) return { ok: false, fault: "unknown_register" };

    if (input.returnFor) {
      const original = await client.query("select 1 from sale where sale_id = $1 and venue_id = $2 and status = 'CLOSED'", [input.returnFor, input.venueId]);
      if (original.rowCount === 0) return { ok: false, fault: "unknown_original_sale" };
    }

    const products = await client.query(
      "select p.product_id, p.active, p.price_excl_e5, p.tax_id, t.rate_e5 from product p join tax t on t.tax_id = p.tax_id where p.venue_id = $1 and p.product_id = any($2::uuid[])",
      [input.venueId, input.lines.map((l) => l.productId)],
    );
    const byId = new Map(products.rows.map((p) => [p.product_id as string, p]));

    const computed: (LineInput & { productId: string; taxId: string; unitDiscountE5: bigint })[] = [];
    for (const line of input.lines) {
      const p = byId.get(line.productId);
      if (!p) return { ok: false, fault: "unknown_product" };
      if (!p.active) return { ok: false, fault: "inactive_product" };
      const discount = line.unitDiscountE5 ?? 0n;
      const price = BigInt(p.price_excl_e5);
      if (discount < 0n || discount > price) return { ok: false, fault: "invalid_discount" };
      computed.push({
        productId: line.productId, taxId: p.tax_id, unitDiscountE5: discount,
        unitPriceE5: price - discount, quantityMilli: line.quantityMilli, taxRateE5: BigInt(p.rate_e5),
      });
    }
    const totals = saleTotals(computed);

    const types = await client.query("select payment_type_id, name, kind, active from payment_type where venue_id = $1", [input.venueId]);
    const typeById = new Map(types.rows.map((t) => [t.payment_type_id as string, t]));
    for (const t of input.tenders) {
      const type = typeById.get(t.paymentTypeId);
      if (!type) return { ok: false, fault: "unknown_payment_type" };
      if (!type.active) return { ok: false, fault: "inactive_payment_type" };
    }
    const cash = types.rows.find((t) => t.kind === "cash" && t.active);
    const CHANGE = "\u0000change";
    const settled = settle(totals.dueCents, input.tenders.map((t) => ({ paymentType: t.paymentTypeId, amountCents: t.amountCents })), CHANGE);
    if (!settled.ok) return { ok: false, fault: settled.fault };
    if (settled.changeCents !== 0n && !cash) return { ok: false, fault: "no_cash_type_for_change" };

    // Everything is valid. From here on, only writes.
    const inserted = await client.query(
      "insert into sale (venue_id, register_id, staff_user_id, idempotency_key, status, return_for, note, created_at) values ($1, $2, $3, $4, 'SAVED', $5, $6, $7) returning sale_id",
      [input.venueId, input.registerId, input.staffUserId, input.idempotencyKey, input.returnFor ?? null, input.note ?? "", now],
    );
    const saleId: string = inserted.rows[0].sale_id;

    let sequence = 0;
    for (const line of computed) {
      sequence += 1;
      const t = lineTotals(line);
      await client.query(
        "insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, quantity_milli, unit_price_e5, unit_discount_e5, price_e5, tax_e5) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        [input.venueId, saleId, sequence, line.productId, line.taxId, String(line.quantityMilli), String(line.unitPriceE5), String(line.unitDiscountE5), String(t.priceE5), String(t.taxE5)],
      );
    }
    for (const p of settled.payments) {
      const typeId = p.paymentType === CHANGE ? (cash!.payment_type_id as string) : p.paymentType;
      await client.query(
        "insert into sale_payment (venue_id, sale_id, payment_type_id, amount_cents, paid_at) values ($1, $2, $3, $4, $5)",
        [input.venueId, saleId, typeId, String(p.amountCents), now],
      );
    }

    const seq = await client.query("update register set invoice_sequence = invoice_sequence + 1 where register_id = $1 returning invoice_sequence", [input.registerId]);
    const invoiceNumber = BigInt(seq.rows[0].invoice_sequence);
    await client.query(
      "update sale set status = 'CLOSED', invoice_number = $2, sale_date = $3, total_price_e5 = $4, total_tax_e5 = $5, due_cents = $6 where sale_id = $1",
      [saleId, String(invoiceNumber), now, String(totals.priceE5), String(totals.taxE5), String(totals.dueCents)],
    );
    await appendAudit(client, {
      venueId: input.venueId, actorId: input.staffUserId, action: input.returnFor ? "sale.returned" : "sale.closed",
      detail: { lines: computed.length, payments: settled.payments.length, due_cents: Number(totals.dueCents), invoice_number: Number(invoiceNumber) },
      occurredAt: now,
    });

    return {
      ok: true,
      sale: { saleId, invoiceNumber, totalPriceE5: totals.priceE5, totalTaxE5: totals.taxE5, dueCents: totals.dueCents, changeCents: settled.changeCents, replayed: false },
    };
  });
}
