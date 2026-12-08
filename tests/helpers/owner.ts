// Test-only: the owner connection, for seeding, inspecting and proving that
// the triggers bind the owner too. Application code never uses this.
import pg from "pg";

let pool: pg.Pool | undefined;

export function ownerPool(): pg.Pool {
  if (!pool) {
    const connectionString = process.env.MIGRATION_DATABASE_URL;
    if (!connectionString) throw new Error("MIGRATION_DATABASE_URL is not set");
    pool = new pg.Pool({ connectionString });
  }
  return pool;
}

export async function closeOwnerPool(): Promise<void> {
  const p = pool;
  pool = undefined;
  if (p) await p.end();
}
