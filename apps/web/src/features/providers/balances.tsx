// What all providers owe (W-33), and choosing one to bill. REQ-PRV-05, REQ-PRV-07.
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { priceLabel } from '../../shared/data/catalogue.js';
import { visitsLabel, type ProviderBalances } from '../../shared/data/provider-billing.js';
import { PROVIDER_LABELS, type ProviderRow } from '../../shared/data/providers.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { PickField } from '../../shared/ui/pick-field.js';
import { Badge } from '../../shared/ui/surface.js';
import { Tile, TILES } from '../../shared/ui/tile.js';

export function Balances({ sums: s }: { readonly sums: ProviderBalances }) {
  const late = s.overdueProviders;
  return (
    <dl aria-label="What providers owe" className={TILES}>
      <Tile title="Owed by providers" value={priceLabel(s.owed)} />
      <Tile title="Overdue" value={priceLabel(s.overdue)}>
        {late > 0 && (
          <Badge tone="red">{`${String(late)} ${late === 1 ? 'provider' : 'providers'}`}</Badge>
        )}
      </Tile>
      <Tile title="Not billed yet" value={priceLabel(s.notBilled)}>
        {s.notBilledVisits > 0 && <Badge tone="neutral">{visitsLabel(s.notBilledVisits)}</Badge>}
      </Tile>
      <Tile title="Collected this month" value={priceLabel(s.collectedThisMonth)} />
    </dl>
  );
}

/** An inactive one too: its last visits are still to be billed. */
export function PickProvider({
  all,
  labSlug,
  onClose,
}: {
  readonly all: readonly ProviderRow[];
  readonly labSlug: string;
  readonly onClose: () => void;
}) {
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const found = all.filter((p) => words.every((w) => p.name.toLowerCase().includes(w)));
  return (
    <Dialog title="Make provider invoice" description="Who is it for?" onClose={onClose}>
      <PickField
        label="Provider"
        placeholder="Name"
        autoFocus
        typed={typed}
        onTyped={setTyped}
        picks={found.map((p) => ({
          id: p.id,
          label: p.name,
          content: (
            <span className="min-w-0 break-words">
              {p.name}
              <span className="block text-muted">
                {PROVIDER_LABELS[p.kind]}
                {p.active ? '' : ' (inactive)'}
              </span>
            </span>
          ),
        }))}
        none="No provider has that name."
        onPick={(providerId) => {
          void navigate({
            to: '/l/$labSlug/finance/providers/$providerId/invoices/new',
            params: { labSlug, providerId },
          });
        }}
      />
    </Dialog>
  );
}
