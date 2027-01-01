import { MONEY_EVENTS, type MoneyKind } from '@labflow/contracts';
// The route tree and its guards (architecture/07 section 3, REQ-TEN-02).
// Guards decide what to show. The API decides what is allowed.
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Navigate,
  Outlet,
  redirect,
  useRouter,
  type ErrorComponentProps,
  type RouterHistory,
} from '@tanstack/react-router';
import { Suspense, type ReactNode } from 'react';
import { AccountFrame } from '../features/account/frame.js';
import { AccountLabs } from '../features/account/labs-page.js';
import { CancelEmailChangePage, ConfirmEmailChangePage } from '../features/account/email-links.js';
import { AccountProfile } from '../features/account/profile-page.js';
import { AccountResponsibilities } from '../features/account/responsibilities-page.js';
import { AccountSecurity } from '../features/account/security-page.js';
import { AccountSessions } from '../features/account/sessions-page.js';
import { AccountSignatures } from '../features/account/signatures-page.js';
import { LabPickerPage } from '../features/lab-select/lab-picker-page.js';
import { DashboardPage } from '../features/dashboard/dashboard-page.js';
import { MoneyCheckCard } from '../features/dashboard/money-check.js';
import { ForgotPasswordPage } from '../features/auth/forgot-password-page.js';
import { InvitePage } from '../features/auth/invite-page.js';
import { MfaSetupPage } from '../features/auth/mfa-setup-page.js';
import { ResetPasswordPage } from '../features/auth/reset-password-page.js';
import { SignInPage } from '../features/auth/sign-in-page.js';
import { StepUpDialog } from '../features/auth/step-up-dialog.js';
import { VerifyEmailPage } from '../features/auth/verify-email-page.js';
import type { SettingsPageName } from '../features/settings/settings-page.js';
import type { Filters } from '../features/worklist/workbench-page.js';
import { APPROVAL_LISTS } from '../features/approvals/lists.js';
import { ApprovalsOff } from '../features/approvals/approvals-off.js';
import { isDay } from '../shared/lib/days.js';
import type { QueueList } from '../shared/data/results.js';
import { landsOnFinance } from '../features/workspace/navigation.js';
import { labContextQuery, LabProvider, useCan, useLab } from '../features/workspace/lab.js';
import { Shell } from '../features/workspace/shell.js';
import { isApiError } from '../shared/lib/api.js';
import { emailLink, takeToken, type LinkPage } from '../shared/lib/email-link.js';
import { rememberLab } from '../shared/lib/last-lab.js';
import { safeReturnTo } from '../shared/lib/return-to.js';
import { locked, meQuery, myLabsQuery, setIdleLimit } from '../shared/lib/session.js';
import { useStore } from '../shared/lib/store.js';
import { Button } from '../shared/ui/button.js';
import { ButtonLink, CardPage } from '../shared/ui/surface.js';
import { Root } from './root.js';

interface RouterContext {
  readonly client: QueryClient;
}

interface ReturnSearch {
  returnTo?: string;
}

const withReturnTo = (search: Record<string, unknown>): ReturnSearch => {
  const returnTo = safeReturnTo(search['returnTo']);
  return returnTo === undefined ? {} : { returnTo };
};

function NotFound() {
  const signedOut = useQuery(meQuery).data === null;
  return (
    <CardPage>
      <h1 className="text-h2">We can't find that page</h1>
      <p className="text-muted">Check the address, or go to your dashboard.</p>
      {signedOut ? (
        <ButtonLink to="/login">Sign in</ButtonLink>
      ) : (
        <ButtonLink to="/labs">Go to dashboard</ButtonLink>
      )}
    </CardPage>
  );
}

/** Inside a lab, for a page the person's roles don't open. The API refuses it too. */
function NoAccess() {
  return (
    <>
      <h1 className="text-h1">You don't have access to this page</h1>
      <p className="text-muted">Ask a Lab Admin if you need it.</p>
    </>
  );
}

function Failed({ error }: ErrorComponentProps) {
  const router = useRouter();
  // The lock screen or the sign in page is already taking over.
  if (isApiError(error, 'SESSION_LOCKED', 'UNAUTHENTICATED', 'LAB_SESSION_ENDED')) return null;
  return (
    <CardPage>
      <h1 className="text-h2">This page didn't load</h1>
      <p className="text-muted">
        {isApiError(error) ? error.message : 'Something went wrong. Try again.'}
      </p>
      <Button onClick={() => void router.invalidate()}>Try again</Button>
    </CardPage>
  );
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Root,
  notFoundComponent: NotFound,
});

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    redirect({ throw: true, to: '/labs', replace: true });
  },
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: withReturnTo,
  beforeLoad: async ({ context, search }) => {
    const me = await context.client.query(meQuery);
    if (me && me.session.state !== 'mfa_pending') {
      redirect({ throw: true, to: search.returnTo ?? '/labs', replace: true });
    }
    return { waitingForCode: me !== null };
  },
  component: function Login() {
    const { waitingForCode } = loginRoute.useRouteContext();
    const { returnTo } = loginRoute.useSearch();
    return <SignInPage waitingForCode={waitingForCode} returnTo={returnTo} />;
  },
});

const forgotRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  validateSearch: (search): { link?: 'expired' } =>
    search['link'] === 'expired' ? { link: 'expired' } : {},
  component: function Forgot() {
    return <ForgotPasswordPage badLink={forgotRoute.useSearch().link === 'expired'} />;
  },
});

/** Moves the token out of the address bar before anything is drawn (SEC-B-06). */
const cleanAddress = (page: LinkPage, hash: string): void => {
  if (hash === '') return;
  takeToken(page, hash);
  redirect({ throw: true, to: page, replace: true });
};

/** The page is new for each link, so nothing typed for one is sent with another. */
const useLinkToken = (page: LinkPage): string | null => {
  const link = useStore(emailLink);
  return link?.page === page ? link.token : null;
};

const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  beforeLoad: ({ location }) => {
    cleanAddress('/reset-password', location.hash);
    if (emailLink.get()?.page !== '/reset-password') {
      redirect({
        throw: true,
        to: '/forgot-password',
        search: { link: 'expired' },
        replace: true,
      });
    }
  },
  component: function Reset() {
    const token = useLinkToken('/reset-password');
    return token === null ? null : <ResetPasswordPage key={token} token={token} />;
  },
});

const verifyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/verify-email',
  beforeLoad: ({ location }) => {
    cleanAddress('/verify-email', location.hash);
  },
  component: function Verify() {
    const token = useLinkToken('/verify-email');
    return <VerifyEmailPage key={token} token={token} />;
  },
});

const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite',
  beforeLoad: ({ location }) => {
    cleanAddress('/invite', location.hash);
  },
  component: function Invite() {
    const token = useLinkToken('/invite');
    return <InvitePage key={token} token={token} />;
  },
});

/** Sends anyone who isn't fully signed in to the sign in page, and back here after. */
async function signedInPerson(client: QueryClient, pathname: string) {
  const me = await client.query(meQuery);
  if (!me || me.session.state === 'mfa_pending') {
    const returnTo = safeReturnTo(pathname);
    redirect({ throw: true, to: '/login', search: returnTo ? { returnTo } : {}, replace: true });
    throw new Error('unreachable: redirect() throws');
  }
  // After a reload of a locked screen.
  if (me.session.state === 'locked') locked.set(true);
  return me;
}

const confirmEmailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/confirm-email-change',
  beforeLoad: async ({ context, location }) => {
    // The link first: signing in must not lose it, and it must not stay in the address.
    cleanAddress('/confirm-email-change', location.hash);
    await signedInPerson(context.client, location.pathname);
  },
  component: function ConfirmEmail() {
    const token = useLinkToken('/confirm-email-change');
    return <ConfirmEmailChangePage key={token} token={token} />;
  },
});

const cancelEmailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/cancel-email-change',
  beforeLoad: ({ location }) => {
    cleanAddress('/cancel-email-change', location.hash);
  },
  component: function CancelEmail() {
    const token = useLinkToken('/cancel-email-change');
    return <CancelEmailChangePage key={token} token={token} />;
  },
});

/** Everything below needs a signed-in person. */
const signedInRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'signed-in',
  beforeLoad: async ({ context, location }) => {
    return { me: await signedInPerson(context.client, location.pathname) };
  },
  component: Outlet,
});

const labsRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: '/labs',
  loader: async ({ context }) => {
    const labs = await context.client.query(myLabsQuery);
    const only = labs.length === 1 ? labs[0] : undefined;
    if (only) {
      redirect({
        throw: true,
        to: '/l/$labSlug/dashboard',
        params: { labSlug: only.slug },
        replace: true,
      });
    }
    return { labs };
  },
  component: function Labs() {
    const { labs } = labsRoute.useLoaderData();
    const { me } = labsRoute.useRouteContext();
    return <LabPickerPage labs={labs} email={me.user.email} />;
  },
});

const mfaRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: '/account/security/mfa',
  validateSearch: withReturnTo,
  component: function Mfa() {
    const { returnTo } = mfaRoute.useSearch();
    return <MfaSetupPage returnTo={returnTo} />;
  },
});

// Your account (A-01). Outside any lab.
const accountRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: '/account',
  beforeLoad: ({ location }) => {
    if (/^\/account\/?$/.test(location.pathname)) {
      redirect({ throw: true, to: '/account/profile', replace: true });
    }
  },
  loader: async ({ context }) => {
    await context.client.query(myLabsQuery);
  },
  component: function Account() {
    return (
      <AccountFrame>
        <Outlet />
        <StepUpDialog />
      </AccountFrame>
    );
  },
});
const accountProfileRoute = createRoute({
  getParentRoute: () => accountRoute,
  path: '/profile',
  component: AccountProfile,
});
const accountSecurityRoute = createRoute({
  getParentRoute: () => accountRoute,
  path: '/security',
  component: AccountSecurity,
});
const accountSessionsRoute = createRoute({
  getParentRoute: () => accountRoute,
  path: '/sessions',
  component: AccountSessions,
});
const accountSignaturesRoute = createRoute({
  getParentRoute: () => accountRoute,
  path: '/signatures',
  component: AccountSignatures,
});
const accountResponsibilitiesRoute = createRoute({
  getParentRoute: () => accountRoute,
  path: '/responsibilities',
  component: AccountResponsibilities,
});
const accountLabsRoute = createRoute({
  getParentRoute: () => accountRoute,
  path: '/labs',
  component: AccountLabs,
});

const labRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: '/l/$labSlug',
  loader: async ({ context, params, location }) => {
    const labs = await context.client.query(myLabsQuery);
    const found = labs.find((l) => l.slug === params.labSlug);
    if (!found) return { labs, active: null };
    try {
      const active = await context.client.query(labContextQuery(found.id));
      setIdleLimit(context.client, active.idleMinutes);
      rememberLab(found.id, context.me.session.sharedComputer);
      // Nothing from another lab stays in memory (REQ-ACC-05).
      context.client.removeQueries({
        predicate: (q) => q.queryKey[0] === 'lab' && q.queryKey[1] !== found.id,
      });
      return { labs, active };
    } catch (error) {
      if (isApiError(error, 'MFA_ENROLMENT_REQUIRED')) {
        const returnTo = safeReturnTo(location.pathname);
        redirect({
          throw: true,
          to: '/account/security/mfa',
          search: returnTo ? { returnTo } : {},
          replace: true,
        });
      }
      if (isApiError(error, 'LAB_NOT_FOUND')) return { labs, active: null };
      throw error;
    }
  },
  component: function Lab() {
    const { labs, active } = labRoute.useLoaderData();
    const { me } = labRoute.useRouteContext();
    if (!active) return <NotFound />;
    // The key throws away every open menu, dialog and form of the last lab.
    return (
      <LabProvider value={active} key={active.lab.id}>
        <Shell labs={labs} user={me.user}>
          <Outlet />
        </Shell>
        <StepUpDialog />
      </LabProvider>
    );
  },
});

const labHomeRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/',
  beforeLoad: ({ params }) => {
    redirect({ throw: true, to: '/l/$labSlug/dashboard', params, replace: true });
  },
});

const dashboardRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/dashboard',
  // From the email after a day with voids, write offs or cancellations (D-125).
  validateSearch: (search): { day?: string } => {
    const day = search['day'];
    return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && isDay(day) ? { day } : {};
  },
  component: function Dashboard() {
    const active = useLab();
    const { lab } = active;
    const seesVoids = useCan()('audit.read');
    const { day } = dashboardRoute.useSearch();
    const { me } = dashboardRoute.useRouteContext();
    if (landsOnFinance(active)) {
      return <Navigate to="/l/$labSlug/finance" params={{ labSlug: lab.slug }} replace />;
    }
    return (
      <DashboardPage
        active={active}
        fullName={me.user.fullName}
        moneyCheck={
          seesVoids ? <MoneyCheckCard labId={lab.id} labSlug={lab.slug} day={day} /> : null
        }
      />
    );
  },
});

const staffRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/staff',
  // From Lab settings, Security and Roles: only the people they count.
  validateSearch: (search): { twoStep?: 'off'; role?: 'lab_manager' } =>
    search['twoStep'] === 'off'
      ? { twoStep: 'off' }
      : search['role'] === 'lab_manager'
        ? { role: 'lab_manager' }
        : {},
  component: function Staff() {
    const active = useLab();
    const { twoStep, role } = staffRoute.useSearch();
    return useCan()('members.read') ? (
      <Later>
        <StaffPage active={active} only={twoStep ? 'without_two_step' : (role ?? null)} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});

// Loaded when first opened, so signing in stays quick (architecture/07 section 9).
const BookingsPage = lazyRouteComponent(
  () => import('../features/bookings/bookings-page.js'),
  'BookingsPage',
);
const PatientBookings = lazyRouteComponent(
  () => import('../features/bookings/patient-bookings.js'),
  'PatientBookings',
);
const PatientVisits = lazyRouteComponent(
  () => import('../features/orders/patient-visits.js'),
  'PatientVisits',
);
const OrderPage = lazyRouteComponent(() => import('../features/orders/order-page.js'), 'OrderPage');
const CancelOrderDialog = lazyRouteComponent(
  () => import('../features/orders/cancel-order.js'),
  'CancelOrderDialog',
);
const WorkbenchPage = lazyRouteComponent(
  () => import('../features/worklist/workbench-page.js'),
  'WorkbenchPage',
);
const ApprovalsPage = lazyRouteComponent(
  () => import('../features/approvals/approvals-page.js'),
  'ApprovalsPage',
);
const ReportsPage = lazyRouteComponent(
  () => import('../features/reports/reports-page.js'),
  'ReportsPage',
);
const PatientsPage = lazyRouteComponent(
  () => import('../features/patients/patients-page.js'),
  'PatientsPage',
);
const PatientPage = lazyRouteComponent(
  () => import('../features/patients/patient-page.js'),
  'PatientPage',
);
const StaffPage = lazyRouteComponent(() => import('../features/staff/staff-page.js'), 'StaffPage');
const SettingsPage = lazyRouteComponent(
  () => import('../features/settings/settings-page.js'),
  'SettingsPage',
);
const VisitReport = lazyRouteComponent(
  () => import('../features/reports/visit-report.js'),
  'VisitReport',
);
const InvoiceLinkPage = lazyRouteComponent(
  () => import('../features/billing/link-page.js'),
  'InvoiceLinkPage',
);
const CheckPage = lazyRouteComponent(
  () => import('../features/reports/check-page.js'),
  'CheckPage',
);
const TrendsCard = lazyRouteComponent(
  () => import('../features/trends/trends-card.js'),
  'TrendsCard',
);
const VisitPage = lazyRouteComponent(() => import('../features/orders/visit-page.js'), 'VisitPage');
const CataloguePage = lazyRouteComponent(
  () => import('../features/catalogue/catalogue-page.js'),
  'CataloguePage',
);
const CategoriesPage = lazyRouteComponent(
  () => import('../features/catalogue/categories-page.js'),
  'CategoriesPage',
);
const ProvidersPage = lazyRouteComponent(
  () => import('../features/providers/providers-page.js'),
  'ProvidersPage',
);
const FinancePage = lazyRouteComponent(
  () => import('../features/billing/finance-page.js'),
  'FinancePage',
);
const InvoicesPage = lazyRouteComponent(
  () => import('../features/billing/invoices-page.js'),
  'InvoicesPage',
);
const InvoicePage = lazyRouteComponent(
  () => import('../features/billing/invoice-page.js'),
  'InvoicePage',
);
const ProviderBilling = lazyRouteComponent(
  () => import('../features/billing/provider-tabs.js'),
  'ProviderBilling',
);
const ProviderInvoicePage = lazyRouteComponent(
  () => import('../features/billing/provider-invoice-page.js'),
  'ProviderInvoicePage',
);
const NewProviderInvoicePage = lazyRouteComponent(
  () => import('../features/billing/new-provider-invoice-page.js'),
  'NewProviderInvoicePage',
);
const ProviderPage = lazyRouteComponent(
  () => import('../features/providers/provider-page.js'),
  'ProviderPage',
);
const Later = ({ children }: { readonly children: ReactNode }) => (
  <Suspense
    fallback={
      <p role="status" className="text-muted">
        Loading…
      </p>
    }
  >
    {children}
  </Suspense>
);
const patientsRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/patients',
  validateSearch: (search): { register?: true } =>
    search['register'] === true ? { register: true } : {},
  component: function Patients() {
    const active = useLab();
    const { register } = patientsRoute.useSearch();
    const navigate = patientsRoute.useNavigate();
    return useCan()('patients.read') ? (
      <Later>
        <PatientsPage
          active={active}
          registering={register === true}
          onRegistering={(open) => {
            void navigate({ search: open ? { register: true } : {}, replace: true });
          }}
        />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const patientRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/patients/$patientId',
  component: function OnePatient() {
    const active = useLab();
    const { patientId } = patientRoute.useParams();
    const can = useCan();
    // The key: nothing of one patient, typed or loaded, is ever shown on another.
    return can('patients.read') ? (
      <Later>
        <PatientPage
          key={patientId}
          active={active}
          patientId={patientId}
          below={
            <Later>
              {can('orders.read') && (
                <PatientVisits
                  labId={active.lab.id}
                  labSlug={active.lab.slug}
                  patientId={patientId}
                />
              )}
              {can('results.read') && (
                <TrendsCard labId={active.lab.id} labSlug={active.lab.slug} patientId={patientId} />
              )}
              {can('bookings.read') && (
                <PatientBookings labId={active.lab.id} patientId={patientId} />
              )}
            </Later>
          }
        />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const bookingsRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/bookings',
  // From "Book a visit" on a patient's page. An id, never a name (SEC-B-06).
  validateSearch: (search): { patient?: string } => {
    const { patient } = search;
    return typeof patient === 'string' && UUID.test(patient) ? { patient } : {};
  },
  component: function LabBookings() {
    const active = useLab();
    const { patient } = bookingsRoute.useSearch();
    const navigate = bookingsRoute.useNavigate();
    return useCan()('bookings.read') ? (
      <Later>
        <BookingsPage
          active={active}
          patientId={patient ?? null}
          onPatientUsed={() => {
            if (patient) void navigate({ search: {}, replace: true });
          }}
        />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const orderRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/patients/$patientId/order',
  // The arrived booking this visit is for. An id, never a name (SEC-B-06).
  validateSearch: (search): { booking?: string } => {
    const { booking } = search;
    return typeof booking === 'string' && UUID.test(booking) ? { booking } : {};
  },
  component: function Order() {
    const active = useLab();
    const { patientId } = orderRoute.useParams();
    const { booking = null } = orderRoute.useSearch();
    // The key: a cart is never carried over to another patient or booking.
    return useCan()('orders.create') ? (
      <Later>
        <OrderPage
          key={`${patientId} ${booking ?? ''}`}
          active={active}
          patientId={patientId}
          bookingId={booking}
        />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const visitRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/visits/$visitId',
  component: function OneVisit() {
    const active = useLab();
    const { visitId } = visitRoute.useParams();
    const can = useCan();
    return can('orders.read') ? (
      <Later>
        <VisitPage
          key={visitId}
          active={active}
          visitId={visitId}
          report={can('reports.read') && <VisitReport active={active} visitId={visitId} />}
        />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
// The link in an email to a provider (P-12, REQ-PRV-05). For anyone who has it.
const invoiceLinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invoice',
  beforeLoad: ({ location }) => {
    cleanAddress('/invoice', location.hash);
  },
  component: function InvoiceLink() {
    const token = useLinkToken('/invoice');
    return (
      <Suspense fallback={null}>
        <InvoiceLinkPage key={token} token={token} />
      </Suspense>
    );
  },
});
// The address in a report's QR (P-10, REQ-REP-06). For anyone, signed in or not.
const checkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/r/$code',
  component: function Check() {
    const { code } = checkRoute.useParams();
    return (
      <Suspense fallback={null}>
        <CheckPage key={code} code={code} />
      </Suspense>
    );
  },
});
const reportsRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/reports',
  component: function Reports() {
    const active = useLab();
    return useCan()('reports.read') ? (
      <Later>
        <ReportsPage active={active} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const workbenchRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/workbench',
  // What is shown. Never what was typed to find someone (SEC-B-06).
  validateSearch: ({ show, day, category }): Filters => ({
    ...(show === 'pending' || show === 'returned' || show === 'completed' || show === 'all'
      ? { show }
      : {}),
    ...(typeof day === 'string' && DAY.test(day) && !Number.isNaN(Date.parse(day)) ? { day } : {}),
    ...(typeof category === 'string' && UUID.test(category) ? { category } : {}),
  }),
  component: function Workbench() {
    const active = useLab();
    const filters = workbenchRoute.useSearch();
    const navigate = workbenchRoute.useNavigate();
    return useCan()('results.read') ? (
      <Later>
        <WorkbenchPage
          active={active}
          filters={filters}
          onFilters={(search) => {
            void navigate({ search, replace: true });
          }}
          cancelDialog={(cancelling) => (
            <Suspense fallback={null}>
              <CancelOrderDialog labId={active.lab.id} {...cancelling} />
            </Suspense>
          )}
        />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const approvalsRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/approvals',
  validateSearch: ({ show }): { readonly show?: QueueList } => {
    const list = APPROVAL_LISTS.find((l) => l === show);
    return list ? { show: list } : {};
  },
  component: function Approvals() {
    const active = useLab();
    const { show } = approvalsRoute.useSearch();
    const navigate = approvalsRoute.useNavigate();
    const can = useCan()('results.return');
    // An old link in a lab without a separate approval (REQ-LAB-09).
    if (can && active.approvalsOff) return <ApprovalsOff />;
    return can ? (
      <Later>
        <ApprovalsPage
          active={active}
          show={show}
          onShow={(list) => {
            void navigate({ search: { show: list }, replace: true });
          }}
        />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const catalogueRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/catalogue',
  component: function Catalogue() {
    const active = useLab();
    return useCan()('catalog.read') ? (
      <Later>
        <CataloguePage active={active} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const categoriesRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/catalogue/categories',
  component: function Categories() {
    const active = useLab();
    return useCan()('catalog.read') ? (
      <Later>
        <CategoriesPage active={active} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});

const providersRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/finance/providers',
  component: function Providers() {
    const active = useLab();
    return useCan()('providers.read') ? (
      <Later>
        <ProvidersPage active={active} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const financeRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/finance',
  component: function Finance() {
    const active = useLab();
    return useCan()('analytics.financial') ? (
      <Later>
        <FinancePage active={active} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const invoicesRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/finance/invoices',
  validateSearch: (search: Record<string, unknown>): { status?: 'overdue' } =>
    search['status'] === 'overdue' ? { status: 'overdue' } : {},
  component: function Invoices() {
    const active = useLab();
    return useCan()('billing.read') ? (
      <Later>
        <InvoicesPage active={active} status={invoicesRoute.useSearch().status} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const invoiceRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/finance/invoices/$invoiceId',
  component: function OneInvoice() {
    const active = useLab();
    const { invoiceId } = invoiceRoute.useParams();
    return useCan()('billing.read') ? (
      <Later>
        <InvoicePage key={invoiceId} active={active} invoiceId={invoiceId} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const newProviderInvoiceRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/finance/providers/$providerId/invoices/new',
  component: function NewProviderInvoice() {
    const active = useLab();
    const { providerId } = newProviderInvoiceRoute.useParams();
    return useCan()('billing.provider_invoices.manage') ? (
      <Later>
        <NewProviderInvoicePage key={providerId} active={active} providerId={providerId} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const providerInvoiceRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/finance/providers/$providerId/invoices/$prvId',
  component: function OneProviderInvoice() {
    const active = useLab();
    const { prvId } = providerInvoiceRoute.useParams();
    return useCan()('billing.read') ? (
      <Later>
        <ProviderInvoicePage key={prvId} active={active} providerInvoiceId={prvId} />
      </Later>
    ) : (
      <NoAccess />
    );
  },
});
const providerRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/finance/providers/$providerId',
  component: function OneProvider() {
    const active = useLab();
    const { providerId } = providerRoute.useParams();
    return useCan()('providers.read') ? (
      <Later>
        <ProviderPage key={providerId} active={active} providerId={providerId}>
          <ProviderBilling active={active} providerId={providerId} />
        </ProviderPage>
      </Later>
    ) : (
      <NoAccess />
    );
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => labRoute,
  path: '/settings',
  beforeLoad: ({ params, location }) => {
    if (/\/settings\/?$/.test(location.pathname)) {
      redirect({ throw: true, to: '/l/$labSlug/settings/profile', params, replace: true });
    }
  },
  component: Outlet,
});

function Settings({
  page,
  activity,
}: {
  readonly page: SettingsPageName;
  readonly activity?: { readonly day?: string; readonly kind?: MoneyKind };
}) {
  const active = useLab();
  const can = useCan();
  const client = useQueryClient();
  const router = useRouter();
  if (!can('settings.read')) return <NoAccess />;
  return (
    <Later>
      <SettingsPage
        active={active}
        page={page}
        {...(activity && { activity })}
        onSaved={async () => {
          const { queryKey } = labContextQuery(active.lab.id);
          await client.invalidateQueries({ queryKey, exact: true });
          await client.invalidateQueries({ queryKey: myLabsQuery.queryKey });
          await router.invalidate();
        }}
      />
    </Later>
  );
}

const profileRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/profile',
  component: () => <Settings page="profile" />,
});
const regionRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/region',
  component: () => <Settings page="region" />,
});

const brandingRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/branding',
  component: () => <Settings page="branding" />,
});
const approvalRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/approval',
  component: () => <Settings page="approval" />,
});
const numberingRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/numbering',
  component: () => <Settings page="numbering" />,
});
const paymentsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/payments',
  component: () => <Settings page="payments" />,
});
const rolesRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/roles',
  component: () => <Settings page="roles" />,
});
const labSecurityRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/security',
  component: () => <Settings page="security" />,
});

const privacyRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/privacy',
  component: () => <Settings page="privacy" />,
});

const activityRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/activity',
  // From the daily money card, and the email after a day with any (D-125).
  validateSearch: (search): { day?: string; kind?: MoneyKind } => {
    const { day } = search;
    const kind = (Object.keys(MONEY_EVENTS) as MoneyKind[]).find((k) => k === search['kind']);
    return {
      ...(typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && isDay(day) && { day }),
      ...(kind && { kind }),
    };
  },
  component: function Activity() {
    const search = activityRoute.useSearch();
    return useCan()('audit.read') ? <Settings page="activity" activity={search} /> : <NoAccess />;
  },
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  loginRoute,
  forgotRoute,
  resetRoute,
  verifyRoute,
  inviteRoute,
  confirmEmailRoute,
  cancelEmailRoute,
  checkRoute,
  invoiceLinkRoute,
  signedInRoute.addChildren([
    labsRoute,
    mfaRoute,
    accountRoute.addChildren([
      accountProfileRoute,
      accountSecurityRoute,
      accountSessionsRoute,
      accountSignaturesRoute,
      accountResponsibilitiesRoute,
      accountLabsRoute,
    ]),
    labRoute.addChildren([
      labHomeRoute,
      dashboardRoute,
      patientsRoute,
      patientRoute,
      orderRoute,
      visitRoute,
      bookingsRoute,
      workbenchRoute,
      approvalsRoute,
      reportsRoute,
      catalogueRoute,
      categoriesRoute,
      providersRoute,
      financeRoute,
      invoicesRoute,
      invoiceRoute,
      providerRoute,
      newProviderInvoiceRoute,
      providerInvoiceRoute,
      staffRoute,
      settingsRoute.addChildren([
        profileRoute,
        brandingRoute,
        approvalRoute,
        numberingRoute,
        rolesRoute,
        regionRoute,
        paymentsRoute,
        labSecurityRoute,
        privacyRoute,
        activityRoute,
      ]),
    ]),
  ]),
]);

export function makeRouter(client: QueryClient, history?: RouterHistory) {
  return createRouter({
    routeTree,
    context: { client },
    defaultErrorComponent: Failed,
    defaultNotFoundComponent: NotFound,
    // TanStack Query is the cache. The router always asks it.
    defaultPreload: false,
    defaultStaleTime: 0,
    defaultGcTime: 0,
    ...(history ? { history } : {}),
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
