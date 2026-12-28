// S-01, Phase 0 dashboard: no clinical data yet.
import { PRODUCT_NAME } from '@labflow/contracts';
import { useTitle } from '../../shared/lib/hooks.js';

export function DashboardPage({ labName }: { readonly labName: string }) {
  useTitle('Dashboard');
  const today = new Intl.DateTimeFormat('en-KE', { dateStyle: 'full' }).format(new Date());
  return (
    <>
      <div>
        <h1 className="text-h1">Dashboard</h1>
        <p className="text-[15px] text-muted">
          {today} · {labName}
        </p>
      </div>
      <p className="rounded-lg border border-line bg-surface p-12 text-center text-muted shadow-sm">
        Your lab is set up on {PRODUCT_NAME}. Patients, tests and billing arrive in the next
        release.
      </p>
    </>
  );
}
