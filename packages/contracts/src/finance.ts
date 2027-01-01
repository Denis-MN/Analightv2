// What came in and what is owed (P1-15a). REQ-DSH-02, REQ-PRV-07. Screen: W-13.
//
// Sums, invoice numbers and a patient's ID. Never a patient's name, a test or a result.
import { z } from 'zod';
import { defineRoute } from './routes.js';

/** The periods to choose from, in days. Today is the last one. */
export const FINANCE_DAYS = [7, 30, 90] as const;
export const OVERDUE_SHOWN = 5;
const sum = z.string();

export const getFinanceOverview = defineRoute({
  id: 'getFinanceOverview',
  method: 'GET',
  path: '/labs/:labId/analytics/finance',
  summary:
    'Money collected and owed, as of today in the lab (REQ-DSH-02). Collected: payments of patients and providers by the day they were paid, voided ones left out. The same rules as the invoice list. Overdue: the five longest overdue, by invoice number and patient ID. A provider is named only to people who may see providers.',
  access: { kind: 'lab', permission: 'analytics.financial' },
  response: z.strictObject({
    today: z.iso.date(),
    collected: z.strictObject({
      today: sum,
      paymentsToday: z.int(),
      /** From Monday. */
      week: sum,
      /** Against the same days of last week, in percent. null: nothing came in then. */
      weekChange: z.int().nullable(),
    }),
    patients: z.strictObject({ owed: sum, invoices: z.int() }),
    providers: z.strictObject({ owed: sum, overdueInvoices: z.int() }),
    notBilled: z.strictObject({ total: sum, visits: z.int(), providers: z.int() }),
    /** The last 90 days, oldest first. */
    days: z.array(z.strictObject({ date: z.iso.date(), collected: sum })),
    periods: z.array(
      z.strictObject({
        days: z.union(FINANCE_DAYS.map((d) => z.literal(d))),
        collected: sum,
        /** bank: transfers and cheques. */
        methods: z.strictObject({ mpesa: sum, cash: sum, bank: sum, card: sum }),
      }),
    ),
    overdue: z.strictObject({
      invoices: z.int(),
      longest: z.array(
        z.strictObject({
          kind: z.enum(['patient', 'provider']),
          id: z.uuid(),
          invoiceNumber: z.string(),
          /** The patient's ID, or the provider's name. */
          owedBy: z.string().nullable(),
          providerId: z.uuid().nullable(),
          balance: sum,
          daysOverdue: z.int(),
        }),
      ),
    }),
  }),
});
