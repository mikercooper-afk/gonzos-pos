// Review 4 (8 December 2026): the default privilege on new functions, schema
// names inside rule functions, and the five reviewer mutants that survived.
// Direct SQL as the application login unless a comment says otherwise.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closePool, getPool, withTransaction } from "../src/lib/db";
import { closeOwnerPool, ownerPool } from "./helpers/owner";
import { closeSale } from "../src/modules/sale/record";
import { seedVenue, type Seed } from "./helpers/seed";

let s: Seed;
const now = new Date("2026-12-08T19:30:00Z");
beforeAll(async () => { s = await seedVenue(); });
afterAll(async () => { await closePool(); await closeOwnerPool(); });

const app = () => getPool();
const openSale = async (returnFor: string | null = null): Promise<string> =>
  (await app().query("insert into sale (venue_id, register_id, staff_user_id, idempotency_key, request_hash, status, return_for, created_at) values ($1, $2, $3, $4, 'x', 'SAVED', $5, now()) returning sale_id",
    [s.venueId, s.registerId, s.staffId, randomUUID(), returnFor])).rows[0].sale_id;
const soldR40 = async (): Promise<{ saleId: string; lineId: string }> => {
  const r = await closeSale({ venueId: s.venueId, registerId: s.registerId, staffUserId: s.staffId, idempotencyKey: randomUUID(),
    lines: [{ productId: s.r40, quantityMilli: 1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: 4000n }] }, now);
  if (!r.ok) throw new Error("setup failed");
  const lineId = (await ownerPool().query("select sale_line_id from sale_line where sale_id = $1", [r.sale.saleId])).rows[0].sale_line_id;
  return { saleId: r.sale.saleId, lineId };
};
const returnLine = "insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5, return_of_line) values ($1, $2, 1, $3, $4, $5, -1000, 3478000, -3478000, $6, $7)";

describe("functions are never left executable by everyone", () => {
  test("a function the owner creates later is not executable by the application login", async () => {
    // Owner connection: only the owner can create a function.
    const c = await ownerPool().connect();
    try {
      await c.query("BEGIN");
      await c.query("create function public.zz_probe_fn() returns int language sql as 'select 1'");
      const row = (await c.query("select has_function_privilege($1, 'public.zz_probe_fn()', 'execute') as app, has_function_privilege('public', 'public.zz_probe_fn()', 'execute') as everyone", [process.env.APP_DB_USER])).rows[0];
      expect(row).toEqual({ app: false, everyone: false });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  test("whoever owns the sale tables has a default that withholds EXECUTE from PUBLIC in every schema", async () => {
    const rows = (await ownerPool().query(
      `select d.defaclnamespace::int as namespace, d.defaclacl::text as acl
         from pg_default_acl d join pg_class c on c.relowner = d.defaclrole
        where c.oid = 'public.sale'::regclass and d.defaclobjtype = 'f'`)).rows;
    expect(rows.length).toBe(1);
    expect(rows[0].namespace).toBe(0);
    expect(rows[0].acl).not.toMatch(/[{,]=X/);
  });

  test("no function in public is executable by PUBLIC, and only div_round by the application login", async () => {
    const rows = (await ownerPool().query(
      `select p.proname, has_function_privilege('public', p.oid, 'execute') as everyone, has_function_privilege($1, p.oid, 'execute') as app
         from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`, [process.env.APP_DB_USER])).rows;
    expect(rows.length).toBeGreaterThanOrEqual(9);
    expect(rows.filter((r) => r.everyone).map((r) => r.proname)).toEqual([]);
    expect(rows.filter((r) => r.app).map((r) => r.proname)).toEqual(["div_round"]);
  });
});

describe("rule functions name their tables with the schema", () => {
  test("no function body reads or writes a table without public. in front", async () => {
    const tables = (await ownerPool().query("select tablename from pg_tables where schemaname = 'public'")).rows.map((r) => r.tablename as string);
    expect(tables).toContain("sale");
    const fns = (await ownerPool().query("select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace")).rows;
    const bare = new RegExp(`\\b(from|join|update|insert\\s+into|delete\\s+from|truncate)\\s+(only\\s+)?(${tables.join("|")})\\b`, "i");
    const offenders = fns.filter((f) => bare.test(f.prosrc.replace(/--.*$/gm, ""))).map((f) => f.proname);
    expect(offenders).toEqual([]);
  });

  test("every function pins search_path with pg_temp last", async () => {
    const rows = (await ownerPool().query("select proname, proconfig from pg_proc where pronamespace = 'public'::regnamespace")).rows;
    for (const r of rows) expect([r.proname, r.proconfig]).toEqual([r.proname, ["search_path=pg_catalog, public, pg_temp"]]);
  });
});

describe("review 4 surviving mutants", () => {
  test("the definer function refuses to guard any table but public.sale, even when the owner attaches it", async () => {
    // Owner connection: the application login cannot create tables or triggers at all.
    const c = await ownerPool().connect();
    try {
      await c.query("BEGIN");
      await c.query("create table public.zz_probe_sale (like public.sale including defaults)");
      await c.query("create trigger zz_probe before update on public.zz_probe_sale for each row execute function public.sale_refuse_change_when_final()");
      await c.query("insert into public.zz_probe_sale (sale_id, venue_id, register_id, staff_user_id, idempotency_key, request_hash, status, created_at) values ($1, $2, $3, $4, $5, 'x', 'SAVED', now())",
        [randomUUID(), s.venueId, s.registerId, s.staffId, randomUUID()]);
      await c.query("savepoint a");
      await expect(c.query("update public.zz_probe_sale set note = 'changed'")).rejects.toThrow(/only guards public\.sale/);
      await c.query("rollback to savepoint a");
      const untouched = (await c.query("select note from public.zz_probe_sale")).rows[0].note;
      expect(untouched).not.toBe("changed");
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  test("two direct returns of one original line at once: the second waits, then is refused", async () => {
    const sold = await soldR40();
    const a = await app().connect();
    const b = await app().connect();
    try {
      const ra = await openSale(sold.saleId);
      const rb = await openSale(sold.saleId);
      await a.query("BEGIN");
      await a.query(returnLine, [s.venueId, ra, s.r40, s.taxId, 15000, -521700, sold.lineId]);
      await b.query("BEGIN");
      let settled = "pending";
      const second = b.query(returnLine, [s.venueId, rb, s.r40, s.taxId, 15000, -521700, sold.lineId]).then(
        () => { settled = "inserted"; return "inserted"; },
        (e: Error) => { settled = "refused"; return e.message; });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe("pending"); // waiting for the first return to finish
      await a.query("COMMIT");
      expect(await second).toMatch(/return exceeds what was sold/);
      await b.query("ROLLBACK");
      const returned = (await ownerPool().query("select coalesce(-sum(quantity_milli), 0)::int as q from sale_line where return_of_line = $1", [sold.lineId])).rows[0].q;
      expect(returned).toBe(1000);
    } finally {
      await a.query("ROLLBACK").catch(() => undefined);
      await b.query("ROLLBACK").catch(() => undefined);
      a.release();
      b.release();
    }
  });

  test("a direct return line at a tax rate other than the original line's is refused", async () => {
    const sold = await soldR40();
    const ret = await openSale(sold.saleId);
    // Arithmetic is consistent for a zero rate, so only the comparison with the original can refuse it.
    await expect(app().query(returnLine, [s.venueId, ret, s.r40, s.taxId, 0, 0, sold.lineId])).rejects.toThrow(/must match the line it returns/);
    await expect(app().query(returnLine, [s.venueId, ret, s.r40, s.taxId, 14000, -486920, sold.lineId])).rejects.toThrow(/must match the line it returns/);
    await app().query(returnLine, [s.venueId, ret, s.r40, s.taxId, 15000, -521700, sold.lineId]);
  });

  test("voiding clears a sale date the caller tried to keep, and gives no invoice number", async () => {
    const id = await openSale();
    const row = (await app().query("update sale set status = 'VOIDED', sale_date = now() where sale_id = $1 returning status, sale_date, invoice_number", [id])).rows[0];
    expect(row).toEqual({ status: "VOIDED", sale_date: null, invoice_number: null });
  });

  test("an open sale cannot carry a sale date", async () => {
    const id = await openSale();
    await expect(app().query("update sale set sale_date = now() where sale_id = $1", [id])).rejects.toMatchObject({ code: "23514" });
    await expect(withTransaction((c) => c.query("update sale set sale_date = now(), status = 'SAVED' where sale_id = $1", [id]))).rejects.toThrow(/open sale has no invoice number or sale date/);
    expect((await ownerPool().query("select sale_date from sale where sale_id = $1", [id])).rows[0].sale_date).toBeNull();
  });
});

describe("this run's own surviving mutants", () => {
  test("voiding clears an invoice number the owner tried to give", async () => {
    // Owner connection: the application login has no grant on invoice_number.
    const id = await openSale();
    const row = (await ownerPool().query("update sale set status = 'VOIDED', invoice_number = 5, sale_date = now() where sale_id = $1 returning invoice_number, sale_date", [id])).rows[0];
    expect(row).toEqual({ invoice_number: null, sale_date: null });
  });

  test("a line added while the sale is being voided waits, then is refused", async () => {
    const id = await openSale();
    const a = await app().connect();
    const b = await app().connect();
    try {
      await a.query("BEGIN");
      await a.query("update sale set status = 'VOIDED' where sale_id = $1", [id]);
      let settled = "pending";
      const line = b.query("insert into sale_line (venue_id, sale_id, sequence, product_id, tax_id, tax_rate_e5, quantity_milli, unit_price_e5, price_e5, tax_e5) values ($1, $2, 1, $3, $4, 15000, 1000, 435000, 435000, 65250)", [s.venueId, id, s.r5, s.taxId]).then(
        () => { settled = "inserted"; return "inserted"; },
        (e: Error) => { settled = "refused"; return e.message; });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe("pending"); // waiting for the void to finish
      await a.query("COMMIT");
      expect(await line).toMatch(/is VOIDED and its lines and payments cannot change/);
      expect((await ownerPool().query("select count(*)::int as n from sale_line where sale_id = $1", [id])).rows[0].n).toBe(0);
    } finally {
      await a.query("ROLLBACK").catch(() => undefined);
      a.release();
      b.release();
    }
  });

  test("the database refuses a return that names a return, or a sale that is not closed", async () => {
    const sold = await soldR40();
    const ret = await closeSale({ venueId: s.venueId, registerId: s.registerId, staffUserId: s.staffId, idempotencyKey: randomUUID(), returnFor: sold.saleId,
      lines: [{ productId: s.r40, quantityMilli: -1000n }], tenders: [{ paymentTypeId: s.cash, amountCents: -4000n }] }, now);
    if (!ret.ok) throw new Error("setup failed");
    await expect(openSale(ret.sale.saleId)).rejects.toThrow(/closed sale that is not itself a return/);
    const stillOpen = await openSale();
    await expect(openSale(stillOpen)).rejects.toThrow(/closed sale that is not itself a return/);
    await expect(openSale(randomUUID())).rejects.toBeDefined();
  });

  test.each(["total_price_e5", "total_tax_e5", "due_cents"])("even the owner cannot insert a sale that already has %s", async (column) => {
    await expect(ownerPool().query(`insert into sale (venue_id, register_id, staff_user_id, idempotency_key, request_hash, status, created_at, ${column}) values ($1, $2, $3, $4, 'x', 'SAVED', now(), 5)`,
      [s.venueId, s.registerId, s.staffId, randomUUID()])).rejects.toMatchObject({ code: "42501" });
  });
});
