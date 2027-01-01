// The bell against the real database (P1-15e, migration 0046). REQ-CMP-12. Synthetic data only.
import { randomUUID } from 'node:crypto';
import type { getNotifications, listApprovals, ResponseOf } from '@labflow/contracts';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { asOwner, call, db, join, setUp, sign, useBench } from './bench.js';

useBench();
type Item = ResponseOf<typeof getNotifications>['data'][number];

async function start() {
  const bench = await setUp();
  const { lab } = bench;
  const doctor = await join(lab, 'pathologist');
  await sign(lab, doctor);
  const list = async (as: string): Promise<Item[]> => {
    const r = await call(as, 'GET', `/labs/${lab}/notifications`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<ResponseOf<typeof getNotifications>>().data;
  };
  const read = (as: string, upTo: readonly { kind: string; at: string }[]) =>
    call(as, 'POST', `/labs/${lab}/notifications/read`, {
      upTo: upTo.map(({ kind, at }) => ({ kind, at })),
    });
  /** A visit with one result that waits for an approval. */
  const waits = async (value = '5') => {
    const visit = await bench.order();
    const [test] = await bench.testsOf(visit);
    await bench.enter(test, value);
    return { visit, test };
  };
  const sendBack = async ({ visit, test }: Awaited<ReturnType<typeof waits>>) => {
    const r = await call(doctor, 'POST', `/labs/${lab}/visits/${visit}/returns`, { comment: 'Synthetic comment', tests: [{ id: test, version: 1 }] }); // prettier-ignore
    expect(r.statusCode, r.body).toBe(204);
  };
  const changePayments = (by: string) =>
    db.withTenant({ tenantId: lab, userId: by, requestId: randomUUID() }, (tx) =>
      tx.execute(
        sql`INSERT INTO app.lab_payment_settings (tenant_id, updated_by) VALUES (${lab}, ${by})`,
      ),
    );
  return { ...bench, doctor, list, read, waits, sendBack, changePayments };
}

describe('notifications (S-05)', () => {
  it('tells whoever can approve, with the count of the queue, and nobody else', async () => {
    const t = await start();
    expect(await t.list(t.doctor)).toEqual([]);
    await t.waits();
    await t.waits('12');
    const [item, ...more] = await t.list(t.doctor);
    expect(more).toEqual([]);
    expect(item).toMatchObject({ kind: 'to_approve', count: 2, unread: true, by: null });
    const queue = await call(t.doctor, 'GET', `/labs/${t.lab}/approvals?status=approve`);
    expect(queue.json<ResponseOf<typeof listApprovals>>().counts.approve).toBe(item?.count);
    for (const as of [t.technician, t.desk, await join(t.lab, 'finance_officer'), await join(t.lab, 'auditor')]) {
      expect(await t.list(as)).toEqual([]);
    } // prettier-ignore
  });

  it('tells only the person who entered it that a result came back, until it is corrected', async () => {
    const t = await start();
    const other = await join(t.lab, 'lab_technician');
    const first = await t.waits();
    await t.sendBack(first);
    expect(await t.list(t.technician)).toMatchObject([{ kind: 'sent_back', count: 1, by: null }]);
    expect(await t.list(other)).toEqual([]);
    const text = JSON.stringify(await t.list(t.technician));
    expect(text).not.toMatch(/Synthetic|Test Patient|TST-/);
    await t.enter(first.test, '6', { version: 1 });
    expect(await t.list(t.technician)).toEqual([]);
  });

  it('tells Lab Admins who changed the payment details, and never what they are', async () => {
    const t = await start();
    const [admin, second] = [await join(t.lab, 'lab_admin'), await join(t.lab, 'lab_admin')];
    await t.changePayments(second);
    const found = await t.list(admin);
    expect(found).toMatchObject([{ kind: 'payment_details', count: null, unread: true }]);
    expect(found[0]?.by).toBeTruthy();
    expect(Object.keys(found[0] ?? {}).sort()).toEqual(['at', 'by', 'count', 'kind', 'unread']);
    expect(await t.list(t.doctor)).toEqual([]);
    expect(await t.list(await join(t.lab, 'auditor'))).toEqual([]);
  });

  it('remembers what each person read, and a new one is unread again', async () => {
    const t = await start();
    const second = await join(t.lab, 'pathologist');
    await t.waits();
    const unread = async (as: string) => (await t.list(as)).map((n) => n.unread);
    const [shown] = await t.list(t.doctor);
    if (!shown) throw new Error('nothing shown');
    // One that comes in between what was shown and the click stays unread.
    await t.waits();
    expect((await t.read(t.doctor, [shown])).statusCode).toBe(204);
    expect(await unread(t.doctor)).toEqual([true]);
    const [newest] = await t.list(t.doctor);
    if (!newest) throw new Error('nothing shown');
    expect((await t.read(t.doctor, [newest])).statusCode).toBe(204);
    expect(await unread(t.doctor)).toEqual([false]);
    expect(await unread(second)).toEqual([true]);
    // Never back to unread, and never ahead of the clock.
    await t.read(t.doctor, [shown]);
    expect(await unread(t.doctor)).toEqual([false]);
    await t.read(t.doctor, [{ kind: 'to_approve', at: '2099-01-01T00:00:00.000Z' }]);
    await t.waits();
    expect(await unread(t.doctor)).toEqual([true]);
  });

  it('keeps reads apart by person and lab', async () => {
    const t = await start();
    const other = await start();
    await t.waits();
    const [shown] = await t.list(t.doctor);
    await t.read(t.doctor, shown ? [shown] : []);
    expect((await call(other.doctor, 'GET', `/labs/${t.lab}/notifications`)).statusCode).toBe(404);
    expect((await t.read(other.doctor, [{ kind: 'to_approve', at: new Date().toISOString() }])).statusCode).toBe(404); // prettier-ignore
    const kept = await asOwner(t.lab, sql`SELECT user_id, kind FROM app.notification_reads`);
    expect(kept).toEqual([{ user_id: t.doctor, kind: 'to_approve' }]);
    // Whatever it is told, the database writes it for the person at work.
    await db.withTenant({ tenantId: t.lab, userId: t.doctor, requestId: randomUUID() }, (tx) =>
      tx.execute(
        sql`INSERT INTO app.notification_reads (tenant_id, user_id, kind, seen_at)
            VALUES (${t.lab}, ${t.desk}, 'sent_back', now())`,
      ),
    );
    const whose = await asOwner(t.lab, sql`SELECT DISTINCT user_id FROM app.notification_reads`);
    expect(whose).toEqual([{ user_id: t.doctor }]);
    await expect(
      db.withTenant({ tenantId: t.lab, userId: t.desk, requestId: randomUUID() }, (tx) =>
        tx.execute(sql`UPDATE app.notification_reads SET seen_at = now()`),
      ),
    ).rejects.toMatchObject({ cause: { constraint: 'notification_reads_own' } });
    for (const body of [{ upTo: [] }, { upTo: [{ kind: 'x', at: new Date().toISOString() }] }, { upTo: [{ kind: 'sent_back', at: 'x' }] }]) {
      expect((await call(t.doctor, 'POST', `/labs/${t.lab}/notifications/read`, body)).statusCode).toBe(400);
    } // prettier-ignore
  });
});
