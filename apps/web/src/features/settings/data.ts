import {
  getApprovalPolicy,
  getBrandingSettings,
  getLabSettings,
  getNumberingSettings,
  getPaymentSettings,
  getPrivacyNotice,
  getRoleSettings,
  getSecuritySettings,
  type AnswerOf,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../../shared/lib/api.js';

export type ApprovalSettings = AnswerOf<typeof getApprovalPolicy>;
export type LabSettings = AnswerOf<typeof getLabSettings>;
export type BrandingSettings = AnswerOf<typeof getBrandingSettings>;
export type NumberingSettings = AnswerOf<typeof getNumberingSettings>;
export type PaymentSettings = AnswerOf<typeof getPaymentSettings>;
export type PrivacyNoticeSettings = AnswerOf<typeof getPrivacyNotice>;
export type RoleSettings = AnswerOf<typeof getRoleSettings>;
export type SecuritySettings = AnswerOf<typeof getSecuritySettings>;

export const settingsQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'settings'],
    queryFn: () => call(getLabSettings, { params: { labId } }),
  });

export const brandingQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'settings', 'branding'],
    queryFn: () => call(getBrandingSettings, { params: { labId } }),
  });

export const approvalQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'settings', 'approval'],
    queryFn: () => call(getApprovalPolicy, { params: { labId } }),
  });

export const numberingQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'settings', 'numbering'],
    queryFn: () => call(getNumberingSettings, { params: { labId } }),
  });

export const paymentsQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'settings', 'payments'],
    queryFn: () => call(getPaymentSettings, { params: { labId } }),
  });

export const privacyNoticeQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'settings', 'privacy'],
    queryFn: () => call(getPrivacyNotice, { params: { labId } }),
  });

export const rolesQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'settings', 'roles'],
    queryFn: () => call(getRoleSettings, { params: { labId } }),
  });

export const securityQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'settings', 'security'],
    queryFn: () => call(getSecuritySettings, { params: { labId } }),
  });

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export const dayText = (at: string): string => day.format(new Date(at));

/** "Last changed 26 Dec 2026 by Test User 1". Nothing before the first save. */
export function lastChanged(page: {
  readonly changedAt: string | null;
  readonly changedBy: string | null;
}): string | null {
  if (page.changedAt === null) return null;
  const by = page.changedBy === null ? '' : ` by ${page.changedBy}`;
  return `Last changed ${dayText(page.changedAt)}${by}`;
}
