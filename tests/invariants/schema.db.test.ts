import { afterAll, describe, expect, test } from "vitest";
import { closeOwnerPool, ownerPool } from "../helpers/owner";

afterAll(closeOwnerPool);

describe("schema invariants", () => {
  test("every table except venue and schema_migrations carries a not-null venue_id", async () => {
    const res = await ownerPool().query<{ table_name: string }>(
      `select t.table_name from information_schema.tables t
        where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
          and t.table_name not in ('venue', 'schema_migrations')
          and not exists (select from information_schema.columns c
                           where c.table_schema = 'public' and c.table_name = t.table_name
                             and c.column_name = 'venue_id' and c.is_nullable = 'NO')`);
    expect(res.rows.map((r) => r.table_name)).toEqual([]);
  });

  test("no floating point or money-typed columns anywhere", async () => {
    const res = await ownerPool().query<{ col: string }>(
      `select table_name || '.' || column_name as col from information_schema.columns
        where table_schema = 'public' and data_type in ('real', 'double precision', 'money', 'numeric')`);
    expect(res.rows.map((r) => r.col)).toEqual([]);
  });

  test("columns named *_cents are bigint", async () => {
    const res = await ownerPool().query<{ col: string }>(
      `select table_name || '.' || column_name as col from information_schema.columns
        where table_schema = 'public' and column_name like '%\\_cents' and data_type <> 'bigint'`);
    expect(res.rows.map((r) => r.col)).toEqual([]);
  });
});
