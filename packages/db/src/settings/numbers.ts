// A lab's own numbers (P1-02b, REQ-SET-04, D-11, ADR-010, migration 0016).
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

export type NumberKind = 'patient' | 'visit' | 'invoice' | 'provider_invoice' | 'report';

/**
 * Takes the lab's next number. Call it in the transaction that saves the record
 * it names: if that rolls back, the number is free again and nothing is skipped.
 * Take it as late as you can, because others in the lab wait for the commit.
 */
export async function nextNumber(tx: TenantDb, kind: NumberKind): Promise<string> {
  const { rows } = await tx.execute<{ number: string }>(
    sql`SELECT app.next_document_number(${kind}) AS number`,
  );
  const [r] = rows;
  if (!r) throw new Error('no number came back');
  return r.number;
}
