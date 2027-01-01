// W-20: the shell every settings page shares. Only pages that work are listed.
// The rest arrive with Phase 1. REQ-SET-01, 02, 03, 04, 06, 08, REQ-ACC-22.
import type { labContext, MoneyKind, Permission } from '@labflow/contracts';
import { type AnswerOf } from '@labflow/contracts';
import { Link } from '@tanstack/react-router';
import { useTitle, useWide } from '../../shared/lib/hooks.js';
import { ActivityLog } from './activity-log.js';
import { ApprovalForm } from './approval-form.js';
import { BrandingForm } from './branding-form.js';
import {
  approvalQuery,
  brandingQuery,
  numberingQuery,
  privacyNoticeQuery,
  paymentsQuery,
  rolesQuery,
  securityQuery,
  settingsQuery,
} from './data.js';
import { Loaded } from './loaded.js';
import { NumberingForm } from './numbering-form.js';
import { PaymentsForm } from './payments-form.js';
import { PrivacyNotice } from './privacy-notice.js';
import { ProfileForm } from './profile-form.js';
import { RegionForm } from './region-form.js';
import { RolesForm } from './roles-form.js';
import { SecurityForm } from './security-form.js';

const PAGES = [
  { to: '/l/$labSlug/settings/profile', label: 'Profile' },
  { to: '/l/$labSlug/settings/branding', label: 'Branding' },
  { to: '/l/$labSlug/settings/approval', label: 'Result approval' },
  { to: '/l/$labSlug/settings/numbering', label: 'Numbering' },
  { to: '/l/$labSlug/settings/region', label: 'Region' },
  { to: '/l/$labSlug/settings/payments', label: 'Payments' },
  { to: '/l/$labSlug/settings/roles', label: 'Roles' },
  { to: '/l/$labSlug/settings/security', label: 'Security' },
  { to: '/l/$labSlug/settings/privacy', label: 'Privacy notice' },
  { to: '/l/$labSlug/settings/activity', label: 'Activity log', needs: 'audit.read' },
] as const satisfies readonly { to: string; label: string; needs?: Permission }[];

export type SettingsPageName =
  | 'profile'
  | 'branding'
  | 'approval'
  | 'numbering'
  | 'region'
  | 'payments'
  | 'roles'
  | 'security'
  | 'privacy'
  | 'activity';

export function SettingsPage({
  active,
  page,
  activity = {},
  onSaved,
}: {
  readonly active: AnswerOf<typeof labContext>;
  readonly page: SettingsPageName;
  /** What the activity log starts with. */
  readonly activity?: { readonly day?: string; readonly kind?: MoneyKind };
  /** The lab's name may have changed, and other parts of the app show it. */
  readonly onSaved: () => Promise<void>;
}) {
  useTitle('Lab settings');
  const { lab, permissions } = active;
  const wide = useWide();
  const readOnly = !wide || lab.status === 'suspended' || !permissions.includes('settings.manage');
  return (
    <>
      <div>
        <h1 className="text-h1">Lab settings</h1>
        <p className="text-muted">{lab.name}</p>
      </div>
      <div className="flex gap-6 max-[899px]:flex-col">
        <nav aria-label="Lab settings" className="no-print w-[220px] shrink-0 max-[899px]:w-full">
          <ul className="flex flex-col gap-1 max-[899px]:flex-row max-[899px]:flex-wrap">
            {PAGES.filter((p) => !('needs' in p) || permissions.includes(p.needs)).map(
              ({ to, label }) => (
                <li key={to}>
                  <Link
                    to={to}
                    params={{ labSlug: lab.slug }}
                    className="flex h-[38px] items-center rounded-sm px-3 font-medium hover:bg-sunken aria-[current=page]:bg-accent-subtle aria-[current=page]:font-semibold aria-[current=page]:text-on-accent"
                  >
                    {label}
                  </Link>
                </li>
              ),
            )}
          </ul>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          {/* Each form starts again from what was saved when its version changes. */}
          {page === 'activity' ? (
            <ActivityLog
              key={`${activity.day ?? ''} ${activity.kind ?? ''}`}
              active={active}
              day={activity.day}
              kind={activity.kind}
            />
          ) : page === 'profile' || page === 'region' ? (
            <Loaded key="lab" query={settingsQuery(lab.id)}>
              {(now) => {
                const Form = page === 'profile' ? ProfileForm : RegionForm;
                return (
                  <Form key={now.version} settings={now} readOnly={readOnly} onSaved={onSaved} />
                );
              }}
            </Loaded>
          ) : page === 'branding' ? (
            <Loaded key="branding" query={brandingQuery(lab.id)}>
              {(now) => (
                <BrandingForm key={now.version} labId={lab.id} saved={now} readOnly={readOnly} />
              )}
            </Loaded>
          ) : page === 'approval' ? (
            <Loaded key="approval" query={approvalQuery(lab.id)}>
              {(now) => (
                <ApprovalForm
                  // The Lab Manager role is turned on and off on another page.
                  key={`${String(now.version)} ${String(now.labManagerOn)}`}
                  lab={lab}
                  names={active.roleNames}
                  saved={now}
                  readOnly={readOnly || !permissions.includes('settings.approval_policy')}
                  onSaved={onSaved}
                />
              )}
            </Loaded>
          ) : page === 'numbering' ? (
            <Loaded key="numbering" query={numberingQuery(lab.id)}>
              {(now) => (
                <NumberingForm
                  key={`${String(now.version)} ${String(now.locked)}`}
                  labId={lab.id}
                  saved={now}
                  readOnly={readOnly}
                />
              )}
            </Loaded>
          ) : page === 'privacy' ? (
            <Loaded key="privacy" query={privacyNoticeQuery(lab.id)}>
              {(now) => <PrivacyNotice lab={lab} saved={now} readOnly={readOnly} />}
            </Loaded>
          ) : page === 'payments' ? (
            <Loaded key="payments" query={paymentsQuery(lab.id)}>
              {(now) => (
                <PaymentsForm key={now.version} labId={lab.id} saved={now} readOnly={readOnly} />
              )}
            </Loaded>
          ) : page === 'roles' ? (
            <Loaded key="roles" query={rolesQuery(lab.id)}>
              {(now) => (
                <RolesForm
                  key={now.version}
                  lab={lab}
                  saved={now}
                  readOnly={readOnly}
                  onSaved={onSaved}
                />
              )}
            </Loaded>
          ) : (
            <Loaded key="security" query={securityQuery(lab.id)}>
              {(now) => (
                <SecurityForm
                  key={now.version}
                  lab={lab}
                  saved={now}
                  readOnly={readOnly}
                  onSaved={onSaved}
                />
              )}
            </Loaded>
          )}
        </div>
      </div>
    </>
  );
}
