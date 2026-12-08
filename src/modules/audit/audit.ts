// data: appends one audit event. There is no update or delete path, here or in the database.
import type pg from "pg";

export type AuditEvent = {
  venueId: string;
  actorId: string | null;
  action: string;
  /** Counts and amounts only. Never names or card data. */
  detail: Record<string, number | string | boolean | null>;
  occurredAt: Date;
};

export async function appendAudit(client: pg.PoolClient, event: AuditEvent): Promise<number> {
  const res = await client.query<{ audit_event_id: string }>(
    "insert into audit_event (venue_id, actor_id, action, detail, occurred_at) values ($1, $2, $3, $4, $5) returning audit_event_id",
    [event.venueId, event.actorId, event.action, JSON.stringify(event.detail), event.occurredAt],
  );
  return Number(res.rows[0]!.audit_event_id);
}
