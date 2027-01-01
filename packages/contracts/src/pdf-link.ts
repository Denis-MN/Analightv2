// Asking for the PDF of an invoice, a patient's or a provider's (W-16).
import { z } from 'zod';

/** print: the link opens in the browser instead of saving the file. */
export const pdfUse = z.strictObject({ use: z.enum(['save', 'print']) });
export const pdfLink = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ready'), url: z.url(), expiresAt: z.iso.datetime() }),
  z.strictObject({ state: z.literal('preparing') }),
]);
