// Tells every active Lab Admin about a day with voided payments, write offs or cancelled
// orders, once the day is over (D-125, SEC-C-82). Each lab in its own context. The mark
// and the emails are one transaction, so a day is told once or not at all.
import { moneyCheck, queueIdentityEmail, tenancy, type EmailSealer } from '@labflow/db';
import type { Upkeep, WorkerDatabase } from '@labflow/db/worker';
import type { Logger } from './log.js';

export interface MoneyDeps {
  readonly upkeep: Pick<Upkeep, 'labIds'>;
  readonly labs: Pick<WorkerDatabase, 'withLabJob'>;
  readonly sealer: EmailSealer;
  /** Where our own site is. Links go nowhere else. */
  readonly webUrl: string;
  readonly log: Logger;
}

const TTL_SECONDS = 24 * 3600;

export async function runMoney(deps: MoneyDeps, jobId: string): Promise<string> {
  const { upkeep, labs, sealer, webUrl, log } = deps;
  let failed = 0;
  for (const tenantId of await upkeep.labIds()) {
    try {
      const count = await labs.withLabJob({ tenantId, jobId }, async (tx) => {
        const days = await moneyCheck.moneyDaysToTell(tx);
        if (days.length === 0) return 0;
        const lab = await tenancy.getLab(tx);
        const admins = (await tenancy.listMembers(tx)).filter(
          (m) => m.status === 'active' && m.roles.includes('lab_admin'),
        );
        // Nobody to tell. The day stays on the list for a week.
        if (!lab || admins.length === 0) return 0;
        let told = 0;
        for (const day of days) {
          if (!(await moneyCheck.tellMoneyDay(tx, day))) continue;
          const { kinds } = await moneyCheck.moneyCheck(tx, day);
          const of = (kind: moneyCheck.MoneyKind) => {
            const k = kinds.find((x) => x.kind === kind);
            return { count: k?.count ?? 0, total: k?.total ?? '0.00' };
          };
          for (const admin of admins) {
            await queueIdentityEmail(tx, sealer, {
              ttlSeconds: TTL_SECONDS,
              email: {
                kind: 'daily_money_check',
                to: admin.email,
                labName: lab.name,
                day,
                link: `${webUrl}/l/${lab.slug}/dashboard?day=${day}`,
                voided: of('voided_payment'),
                writtenOff: of('written_off'),
                cancelledOrders: of('cancelled_order'),
              },
            });
          }
          told += 1;
        }
        return told;
      });
      if (count > 0) log.info('money.told', { jobId, tenantId, count });
    } catch (error) {
      failed += 1;
      log.error('money.lab_failed', { jobId, tenantId, err: error });
    }
  }
  // Every other lab is done. A retry only repeats what is left.
  if (failed > 0) throw new Error('some labs were not told');
  return 'done';
}
