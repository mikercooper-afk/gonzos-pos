// Test fixture: one venue with the Lightspeed-style setup. Uses the owner connection.
import { randomUUID } from "node:crypto";
import { ownerPool } from "./owner";

export type Seed = {
  venueId: string; staffId: string; registerId: string; taxId: string; noTaxId: string;
  r40: string; r30: string; r5: string; noTax: string; inactive: string;
  cash: string; card: string; inactiveType: string;
};

export async function seedVenue(options: { withCash?: boolean; cashActive?: boolean; invoiceSequence?: string } = {}): Promise<Seed> {
  const db = ownerPool();
  const one = async (sql: string, params: unknown[]): Promise<string> => (await db.query(sql, params)).rows[0].id;
  const venueId = await one("insert into venue (name) values ($1) returning venue_id as id", [`Test venue ${randomUUID()}`]);
  const staffId = await one("insert into staff_user (venue_id, display_name, role) values ($1, 'Cashier', 'cashier') returning staff_user_id as id", [venueId]);
  const registerId = await one("insert into register (venue_id, name, invoice_sequence) values ($1, 'Main Register', $2) returning register_id as id", [venueId, options.invoiceSequence ?? "0"]);
  const taxId = await one("insert into tax (venue_id, name, rate_e5, is_default) values ($1, 'Standard Tax Rate', 15000, true) returning tax_id as id", [venueId]);
  const noTaxId = await one("insert into tax (venue_id, name, rate_e5) values ($1, 'No Tax', 0) returning tax_id as id", [venueId]);
  const product = (sku: string, priceE5: number, tax: string, active = true) =>
    one("insert into product (venue_id, sku, name, tax_id, price_excl_e5, active) values ($1, $2, $2, $3, $4, $5) returning product_id as id", [venueId, sku, tax, priceE5, active]);
  const type = (name: string, kind: string, active = true) =>
    one("insert into payment_type (venue_id, name, kind, active) values ($1, $2, $3, $4) returning payment_type_id as id", [venueId, name, kind, active]);
  return {
    venueId, staffId, registerId, taxId, noTaxId,
    r40: await product("R40", 3478000, taxId), r30: await product("R30", 2609000, taxId), r5: await product("R5", 435000, taxId),
    noTax: await product("NOTAX", 1000000, noTaxId), inactive: await product("OLD", 1739000, taxId, false),
    cash: options.withCash === false ? "" : await type("Cash", "cash", options.cashActive !== false), card: await type("Credit Card", "card"),
    inactiveType: await type("Old Card", "card", false),
  };
}

export async function counts(venueId: string): Promise<{ sales: number; lines: number; payments: number; audits: number; sequence: string }> {
  const res = await ownerPool().query(
    `select (select count(*) from sale where venue_id = $1)::int as sales,
            (select count(*) from sale_line where venue_id = $1)::int as lines,
            (select count(*) from sale_payment where venue_id = $1)::int as payments,
            (select count(*) from audit_event where venue_id = $1)::int as audits,
            (select coalesce(sum(invoice_sequence), 0) from register where venue_id = $1)::text as sequence`, [venueId]);
  return res.rows[0];
}
