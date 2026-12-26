// Text fields shared by more than one route file.
import { z } from 'zod';

/** Plain text, one line (SEC-B-20). Never rendered as HTML. */
export const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (s) => Array.from(s).every((c) => c.charCodeAt(0) > 31 && c.charCodeAt(0) !== 127),
      'no control characters',
    );

export const personName = line(200);
export const personPhone = z.string().regex(/^\+?[0-9 ]{7,20}$/);
