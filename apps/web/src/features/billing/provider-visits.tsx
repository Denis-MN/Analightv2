// A provider's credit visits, to tick for its next invoice (W-34, W-35). REQ-PRV-04, REQ-PRV-05.
import { priceLabel } from '../../shared/data/catalogue.js';
import type { BillableVisit } from '../../shared/data/provider-billing.js';
import { dayOf } from '../../shared/lib/labels.js';
import { LinkButton } from '../../shared/ui/button.js';

const CELL = 'px-3 py-3 first:pl-0 last:pr-0 align-top';
const sumOf = (money: readonly string[]): number => money.reduce((sum, m) => sum + Number(m), 0);

export function VisitsToBill({
  visits,
  unticked,
  onChange,
  onPrices,
}: {
  readonly visits: readonly BillableVisit[];
  /** null: nobody here can tick. */
  readonly unticked: ReadonlySet<string> | null;
  readonly onChange: (unticked: ReadonlySet<string>) => void;
  /** undefined: nobody here can change a price. */
  readonly onPrices?: ((visit: BillableVisit) => void) | undefined;
}) {
  const none = unticked !== null && visits.every((v) => unticked.has(v.invoiceId));
  const every = unticked !== null && !visits.some((v) => unticked.has(v.invoiceId));
  return (
    <div className="relative overflow-x-auto">
      <table aria-label="Visits to bill" className="w-full min-w-[500px] border-collapse text-left">
        <thead>
          <tr className="border-b border-line">
            {unticked !== null && (
              <th scope="col" className={`w-8 ${CELL}`}>
                <input
                  type="checkbox"
                  aria-label="All visits"
                  checked={every}
                  ref={(box) => {
                    if (box) box.indeterminate = !every && !none;
                  }}
                  className="size-4 accent-primary"
                  onChange={() => {
                    onChange(every ? new Set(visits.map((v) => v.invoiceId)) : new Set());
                  }}
                />
              </th>
            )}
            {['Visit', 'Patient', 'Tests', 'Price'].map((name) => (
              <th
                key={name}
                scope="col"
                className={`text-small text-subtle ${CELL} ${name === 'Price' ? 'text-right' : ''}`}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visits.map((v) => {
            const list = sumOf(v.tests.map((t) => t.listPrice));
            const ticked = unticked !== null && !unticked.has(v.invoiceId);
            return (
              <tr key={v.invoiceId} className="border-b border-line last:border-0">
                {unticked !== null && (
                  <td className={CELL}>
                    <input
                      type="checkbox"
                      aria-label={`Visit ${v.visit.visitNumber}`}
                      checked={ticked}
                      className="size-4 accent-primary"
                      onChange={() => {
                        const next = new Set(unticked);
                        if (ticked) next.add(v.invoiceId);
                        else next.delete(v.invoiceId);
                        onChange(next);
                      }}
                    />
                  </td>
                )}
                <td className={`whitespace-nowrap ${CELL}`}>{dayOf(v.date)}</td>
                <td className={`break-words ${CELL}`}>
                  <span className="block font-medium">{v.patient.fullName}</span>
                  <span className="font-mono whitespace-nowrap text-muted">
                    {v.patient.patientNumber}
                  </span>
                </td>
                <td className={`break-words ${CELL}`}>{v.tests.map((t) => t.name).join(', ')}</td>
                <td className={`text-right font-mono whitespace-nowrap ${CELL}`}>
                  {list !== Number(v.total) && (
                    <s className="block text-muted">
                      <span className="sr-only">Catalogue price </span>
                      {priceLabel(list.toFixed(2))}
                    </s>
                  )}
                  {priceLabel(v.total)}
                  {onPrices && (
                    <LinkButton
                      className="ml-auto block font-sans"
                      aria-label={`Edit prices of visit ${v.visit.visitNumber}`}
                      onClick={() => {
                        onPrices(v);
                      }}
                    >
                      Edit prices
                    </LinkButton>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
