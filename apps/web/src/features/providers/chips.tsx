import type { ProviderKind } from '@labflow/contracts';
import { PROVIDER_LABELS } from '../../shared/data/providers.js';
import { Badge } from '../../shared/ui/surface.js';

const TONES = {
  insurance: 'blue',
  hospital: 'violet',
  // Teal in W-33. The design tokens have no teal yet.
  clinic: 'neutral',
  doctor: 'neutral',
} as const;

export const KindChip = ({ kind }: { readonly kind: ProviderKind }) => (
  <Badge tone={TONES[kind]}>{PROVIDER_LABELS[kind]}</Badge>
);
export const StatusChip = ({ active }: { readonly active: boolean }) =>
  active ? <Badge tone="green">Active</Badge> : <Badge tone="neutral">Inactive</Badge>;
