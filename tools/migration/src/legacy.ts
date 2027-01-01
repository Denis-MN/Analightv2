// What the tool reads from the old system, written by hand from architecture/17 (REQ-MIG-02).
// Values come as text, as the database would give them: money is never a float.
// Only the columns that a rule or a check needs. Every row is also kept whole (P2-04).

export type Role = 'super_admin' | 'finance_admin' | 'lab_technician' | 'doctor';
/** An instant, ISO 8601 in UTC. */
export type Instant = string;

export interface LegacyProfile {
  readonly id: string;
  readonly role: Role;
  /** null means active (L5). */
  readonly is_active: boolean | null;
}
export interface LegacyMembership {
  readonly user_id: string;
  readonly role: Role;
  readonly is_active: boolean;
}
export interface LegacyPatient {
  readonly id: string;
  readonly patient_id: string;
  readonly full_name: string;
  readonly gender: string;
  readonly insurance_provider: string | null;
}
export interface LegacyOrder {
  readonly id: string;
  readonly patient_id: string;
  readonly ordered_at: Instant;
}
export interface LegacyResult {
  readonly id: string;
  readonly test_order_id: string;
  readonly entered_at: Instant;
  readonly notes: string | null;
}
export interface LegacyReport {
  readonly id: string;
  readonly patient_id: string;
  readonly collection_date: Instant;
  readonly report_url: string | null;
  readonly remarks: string | null;
}
export interface LegacyInvoice {
  readonly id: string;
  readonly invoice_number: string;
  readonly patient_id: string;
  readonly invoice_type: 'cash' | 'insurance' | 'corporate';
  readonly ordered_at: Instant;
  readonly total_amount: string;
  readonly amount_paid: string;
  readonly discount_amount: string | null;
  readonly status: 'pending' | 'sent' | 'partially_paid' | 'paid' | 'overdue' | 'cancelled';
  readonly notes: string | null;
}
export interface LegacyItem {
  readonly id: string;
  readonly invoice_id: string;
  readonly test_order_id: string;
  readonly price: string;
  /** A test inside a panel: shown, never charged. */
  readonly is_category_item: boolean;
}

export interface Legacy {
  readonly profiles: readonly LegacyProfile[];
  readonly memberships: readonly LegacyMembership[];
  readonly patients: readonly LegacyPatient[];
  readonly orders: readonly LegacyOrder[];
  readonly results: readonly LegacyResult[];
  readonly reports: readonly LegacyReport[];
  readonly invoices: readonly LegacyInvoice[];
  readonly items: readonly LegacyItem[];
}
