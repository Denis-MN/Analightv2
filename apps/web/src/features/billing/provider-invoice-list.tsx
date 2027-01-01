// Invoices to providers: of one (W-34), or of all (W-14). REQ-PRV-05. No patient is in them.
import { Link } from '@tanstack/react-router';
import { priceLabel } from '../../shared/data/catalogue.js';
import {
  PROVIDER_INVOICE_STATUS,
  type ProviderInvoiceRow,
} from '../../shared/data/provider-billing.js';
import { useWide } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { Badge, textLink } from '../../shared/ui/surface.js';

interface Row extends ProviderInvoiceRow {
  readonly provider: { readonly id: string; readonly name?: string };
}
const CELL = 'px-3 py-3 first:pl-0 last:pr-0 align-top';

/** Every row may have its provider, for a list of more than one. */
export function ProviderInvoiceList({
  labSlug,
  rows,
}: {
  readonly labSlug: string;
  readonly rows: readonly Row[];
}) {
  const wide = useWide();
  const many = rows.some((n) => n.provider.name !== undefined);
  const link = (n: Row) => (
    <Link
      to="/l/$labSlug/finance/providers/$providerId/invoices/$prvId"
      params={{ labSlug, providerId: n.provider.id, prvId: n.id }}
      className={`font-mono whitespace-nowrap ${textLink} after:absolute after:inset-0`}
    >
      {n.invoiceNumber}
    </Link>
  );
  const chip = (n: Row) => (
    <Badge tone={PROVIDER_INVOICE_STATUS[n.status].tone}>
      {PROVIDER_INVOICE_STATUS[n.status].label}
    </Badge>
  );
  const period = (n: Row) =>
    n.periodFrom === n.periodTo
      ? dayOf(n.periodFrom)
      : `${dayOf(n.periodFrom)} to ${dayOf(n.periodTo)}`;
  if (!wide) {
    return (
      <ul aria-label="Provider invoices" className="flex flex-col">
        {rows.map((n) => (
          <li
            key={n.id}
            className="relative flex items-start justify-between gap-3 border-b border-line py-3 last:border-0"
          >
            <div className="min-w-0">
              {link(n)}
              {many && <p className="break-words">{n.provider.name}</p>}
              <p className="text-muted">Due {dayOf(n.dueDate)}</p>
              <p className="font-mono">{priceLabel(n.balance)}</p>
            </div>
            {chip(n)}
          </li>
        ))}
      </ul>
    );
  }
  const money = ['Total', 'Balance'];
  return (
    <div className="relative overflow-x-auto">
      <table
        aria-label="Provider invoices"
        className="w-full min-w-[720px] border-collapse text-left"
      >
        <thead>
          <tr className="border-b border-line">
            {[
              'Number',
              ...(many ? ['Provider'] : []),
              'Visits from',
              'Issued',
              'Due',
              ...money,
              'Status',
            ].map((name) => (
              <th
                key={name}
                scope="col"
                className={`text-small text-subtle ${CELL} ${money.includes(name) ? 'text-right' : ''}`}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((n) => (
            <tr key={n.id} className="relative border-b border-line last:border-0 hover:bg-sunken">
              <td className={CELL}>{link(n)}</td>
              {many && <td className={`min-w-[140px] break-words ${CELL}`}>{n.provider.name}</td>}
              <td className={CELL}>{period(n)}</td>
              <td className={`whitespace-nowrap ${CELL}`}>{dayOf(n.issueDate)}</td>
              <td className={`whitespace-nowrap ${CELL}`}>{dayOf(n.dueDate)}</td>
              <td className={`text-right font-mono whitespace-nowrap ${CELL}`}>
                {priceLabel(n.total)}
              </td>
              <td className={`text-right font-mono whitespace-nowrap ${CELL}`}>
                {priceLabel(n.balance)}
              </td>
              <td className={CELL}>{chip(n)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
