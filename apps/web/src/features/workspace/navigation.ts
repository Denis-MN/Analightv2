// The sidebar (S-01, design/02 section 3, REQ-ACC-04). An item shows when its
// feature exists and the person holds its permission in the active lab.
// Never by role name. Hiding is not security: the API checks every request.
import type { labContext, AnswerOf, Permission } from '@labflow/contracts';
import {
  CalendarDays,
  ChartColumn,
  ClipboardCheck,
  ContactRound,
  FileText,
  FlaskConical,
  Handshake,
  LayoutDashboard,
  Microscope,
  ReceiptText,
  Settings,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  readonly key: string;
  /** Under /l/{lab}/. Left out: the key. */
  readonly path?: string;
  readonly label: string;
  readonly group: 'Front desk' | 'Laboratory' | 'Finance' | 'Setup' | null;
  readonly icon: LucideIcon;
  readonly permission: Permission;
  /** Turned on in the PR that ships the feature. */
  readonly shipped: boolean;
  /** Other pages are under its address, and have their own item. */
  readonly exact?: boolean;
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    key: 'dashboard',
    label: 'Dashboard',
    group: null,
    icon: LayoutDashboard,
    permission: 'profile.self',
    shipped: true,
  },
  {
    key: 'patients',
    label: 'Patients',
    group: 'Front desk',
    icon: ContactRound,
    permission: 'patients.read',
    shipped: true,
  },
  {
    key: 'bookings',
    label: 'Bookings',
    group: 'Front desk',
    icon: CalendarDays,
    permission: 'bookings.read',
    shipped: true,
  },
  {
    key: 'workbench',
    label: 'Workbench',
    group: 'Laboratory',
    icon: Microscope,
    permission: 'results.read',
    shipped: true,
  },
  {
    key: 'approvals',
    label: 'Approvals',
    group: 'Laboratory',
    icon: ClipboardCheck,
    permission: 'results.return',
    shipped: true,
  },
  {
    key: 'reports',
    label: 'Reports',
    group: 'Laboratory',
    icon: FileText,
    permission: 'reports.read',
    shipped: true,
  },
  {
    key: 'finance',
    label: 'Finance',
    group: 'Finance',
    icon: ChartColumn,
    permission: 'analytics.financial',
    shipped: true,
    exact: true,
  },
  {
    key: 'invoices',
    path: 'finance/invoices',
    label: 'Invoices',
    group: 'Finance',
    icon: ReceiptText,
    permission: 'billing.read',
    shipped: true,
  },
  {
    key: 'providers',
    path: 'finance/providers',
    label: 'Providers',
    group: 'Finance',
    icon: Handshake,
    permission: 'providers.read',
    shipped: true,
  },
  {
    key: 'catalogue',
    label: 'Catalogue',
    group: 'Setup',
    icon: FlaskConical,
    permission: 'catalog.read',
    shipped: true,
  },
  {
    key: 'staff',
    label: 'Staff',
    group: 'Setup',
    icon: Users,
    permission: 'members.read',
    shipped: true,
  },
  {
    key: 'settings',
    label: 'Lab settings',
    group: 'Setup',
    icon: Settings,
    permission: 'settings.read',
    shipped: true,
  },
];

export const pathOf = (item: NavItem): string => item.path ?? item.key;

export function visibleItems(
  permissions: readonly Permission[],
  items: readonly NavItem[] = NAV_ITEMS,
): NavItem[] {
  return items.filter((item) => item.shipped && permissions.includes(item.permission));
}

type Active = Pick<AnswerOf<typeof labContext>, 'permissions' | 'approvalsOff' | 'roles'>;

/** Finance has its overview in place of the dashboard (W-01). Only where to land, never access. */
export const landsOnFinance = ({ permissions, roles }: Omit<Active, 'approvalsOff'>): boolean =>
  permissions.includes('analytics.financial') && roles.every((r) => r === 'finance_officer');

/** A lab without a separate approval has no queue to open (W-09, REQ-LAB-09). */
export const itemsOf = (active: Active): NavItem[] =>
  visibleItems(active.permissions).filter(
    (i) =>
      (i.key !== 'approvals' || !active.approvalsOff) &&
      (i.key !== 'dashboard' || !landsOnFinance(active)),
  );
