// Text fields shared by more than one route file.
import { z } from 'zod';

/**
 * Characters nobody sees that turn the reading order around, so words or numbers
 * look like others (SEC-C-67, SEC-C-69). No plain text field takes them. Arabic
 * and other right-to-left letters need none of them and are fine.
 */
export const hidesDirection = (s: string): boolean => /\p{Bidi_Control}/u.test(s);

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
    )
    .refine((s) => !hidesDirection(s), 'no direction characters');

/**
 * Plain text on up to `most` lines (REQ-LAB-12). Spaces around each line go, and
 * so do empty lines at the start and the end.
 */
export const lines = (most: number, max: number) =>
  z
    .string()
    .transform((s) =>
      s
        .split(/\r\n|\r|\n/)
        .map((l) => l.trim())
        .join('\n')
        .trim(),
    )
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .refine((s) => s.split('\n').length <= most, 'too many lines')
        .refine(
          (s) => Array.from(s).every((c) => c === '\n' || (c > '\u001f' && c !== '\u007f')),
          'no control characters',
        )
        .refine((s) => !hidesDirection(s), 'no direction characters'),
    );

export const personName = line(200);
export const personPhone = z.string().regex(/^\+?[0-9 ]{7,20}$/);
